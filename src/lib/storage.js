import {
  applyMutationBatch,
  applyMutationInPlace,
  createLocalMutation,
  createSyncState,
  HISTORY_FLOOR_FIELD,
  libraryChecksum,
  materializeNovel,
  materializeNovels,
  nextHistoryFloor,
  pickKnownFields,
  purgeExpiredTombstonesInPlace,
  stableHash,
  TOMBSTONE_RETENTION_MS
} from "./sync-core.js";
import { buildSaveCandidate, findExistingNovelForSave, getHostname, matchesSavedChapterPattern, normalizeUrl } from "./novel-matching.js";
import { getStorageLocal } from "./extension-api.js";
import { canLink } from "./linked-novels.js";

// Earlier layouts, read once to migrate: the pre-sync novel array, then the
// whole sync state in one key (rewritten on every change, however small).
const STORAGE_KEY = "novel-tracker:novels";
const SYNC_STORAGE_KEY = "novel-tracker:sync-state";
// The sync state without its novels, plus `novelIds`; each novel has its own key.
const LIBRARY_INDEX_KEY = "novel-tracker:library";
const NOVEL_KEY_PREFIX = "novel-tracker:novel:";

const novelKey = (id) => `${NOVEL_KEY_PREFIX}${id}`;

/** True for the keys a library read depends on, for pages that re-read on change. */
export function isLibraryStorageKey(key) {
  return key === LIBRARY_INDEX_KEY || String(key).startsWith(NOVEL_KEY_PREFIX);
}

// Each novel as last read or written here, so a save writes only the novels
// that changed. Sound because the background is the only writer and reads
// before every write (see background.js). Local writes change novels in place
// and name them in `touched`; any other state is compared field by field.
let storedNovels = new Map();
const touched = new WeakMap();
// Novels exactly as a read returned them. One saved without being named in
// `touched` may have been edited in place, so it is always written.
const readNovels = new WeakSet();

function markTouched(state, novelId) {
  if (!touched.has(state.novels)) touched.set(state.novels, new Set());
  touched.get(state.novels).add(novelId);
}

/** Applies a mutation this device authored to a state it just read, and queues it for sync. */
export function recordLocalMutation(state, mutation) {
  applyMutationInPlace(state, mutation);
  state.pendingMutations.push(mutation);
  markTouched(state, mutation.novelId);
  return state;
}

function getStorageArea() {
  const storage = getStorageLocal();
  if (storage) {
    return storage;
  }

  return {
    async get(key) {
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.map((item) => {
        const raw = globalThis.localStorage?.getItem(item);
        return [item, raw ? JSON.parse(raw) : undefined];
      }));
    },
    async set(value) {
      for (const [key, val] of Object.entries(value)) {
        globalThis.localStorage?.setItem(key, JSON.stringify(val));
      }
    },
    async remove(key) {
      for (const item of Array.isArray(key) ? key : [key]) globalThis.localStorage?.removeItem(item);
    }
  };
}

function legacyEventId(novelId, entry, index) {
  return `legacy:${novelId}:${encodeURIComponent(normalizeUrl(entry.url))}:${entry.readAt || index}`;
}

export function toEvent(entry, novelId, index, deviceId) {
  const parsed = Date.parse(entry.readAt || "");
  return {
    id: entry.id || legacyEventId(novelId, entry, index),
    url: normalizeUrl(entry.url),
    label: String(entry.label || "").trim(),
    source: entry.source || "manual",
    readAt: { wallMs: Number.isFinite(parsed) ? parsed : index, logical: 0, actorId: deviceId }
  };
}

async function readLibrary(storage, { novelIds = [], ...index }) {
  const stored = novelIds.length ? await storage.get(novelIds.map(novelKey)) : {};
  const novels = {};
  storedNovels = new Map();
  for (const id of novelIds) {
    const novel = stored[novelKey(id)];
    // A reader can land between the writer's set and its removal of a novel.
    if (!novel) continue;
    novels[id] = novel;
    readNovels.add(novel);
    storedNovels.set(id, { novel, json: "" });
  }
  return { ...index, novels };
}

function withoutExpiredTombstones(state) {
  purgeExpiredTombstonesInPlace(state);
  return state;
}

export async function getSyncState() {
  const storage = getStorageArea();
  const { [LIBRARY_INDEX_KEY]: index } = await storage.get([LIBRARY_INDEX_KEY]);
  if (index?.version) {
    return withoutExpiredTombstones(await readLibrary(storage, index));
  }

  storedNovels = new Map();
  const result = await storage.get([SYNC_STORAGE_KEY, STORAGE_KEY]);
  const migrated = async (state) => {
    await saveSyncState(state);
    if (result[SYNC_STORAGE_KEY] || result[STORAGE_KEY]) await storage.remove?.([SYNC_STORAGE_KEY, STORAGE_KEY]);
    return state;
  };
  if (result[SYNC_STORAGE_KEY]?.version) {
    return withoutExpiredTombstones(await migrated(result[SYNC_STORAGE_KEY]));
  }

  let state = createSyncState();
  const legacyNovels = Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
  for (const [index, legacy] of legacyNovels.entries()) {
    const novelId = legacy.id || globalThis.crypto.randomUUID();
    const history = normalizeChapterHistory(legacy.chapterHistory);
    const event = toEvent(history[history.length - 1] || {
      url: legacy.lastReadChapterUrl,
      label: legacy.lastReadChapterLabel,
      readAt: legacy.updatedAt
    }, novelId, index, state.deviceId);
    const mutation = {
      mutationId: `migration:${novelId}`,
      deviceId: state.deviceId,
      novelId,
      generation: 1,
      clock: event.readAt,
      type: "novel.create",
      payload: { ...pickKnownFields(legacy), event }
    };
    applyMutationInPlace(state, mutation);
    state.pendingMutations.push(mutation);
    for (const [historyIndex, item] of history.entries()) {
      const importedEvent = toEvent(item, novelId, historyIndex, state.deviceId);
      const historyMutation = {
        ...mutation,
        mutationId: `migration:${novelId}:${importedEvent.id}`,
        clock: importedEvent.readAt,
        type: "checkpoint.record",
        payload: { event: importedEvent }
      };
      applyMutationInPlace(state, historyMutation);
      state.pendingMutations.push(historyMutation);
    }
  }
  return migrated(state);
}

function hasChanged(baseline, id, novel, changedIds) {
  const stored = baseline.get(id);
  if (!stored) return true;
  if (changedIds) return changedIds.has(id);
  if (readNovels.has(novel)) return true;
  stored.json ||= JSON.stringify(stored.novel);
  return stored.json !== JSON.stringify(novel);
}

export async function saveSyncState(state) {
  const storage = getStorageArea();
  const { novels = {}, ...index } = state;
  const baseline = storedNovels;
  const changedIds = touched.get(novels);
  const ids = Object.keys(novels);
  const changes = { [LIBRARY_INDEX_KEY]: { ...index, novelIds: ids } };
  for (const id of ids) {
    if (hasChanged(baseline, id, novels[id], changedIds)) changes[novelKey(id)] = novels[id];
  }
  const removed = [...baseline.keys()].filter((id) => !Object.hasOwn(novels, id)).map(novelKey);
  // Index and changed novels in one set, so the writer never reads a mix.
  await storage.set(changes);
  // What was just written is the new baseline; it must not change in place untracked.
  storedNovels = new Map(ids.map((id) => [id, changes[novelKey(id)] ? { novel: structuredClone(novels[id]), json: "" } : baseline.get(id)]));
  touched.delete(novels);
  if (removed.length) await storage.remove?.(removed);
}

/**
 * Links this device's library to `subject`, queueing whatever that account
 * has not seen from this device.
 *
 * Accounts are remembered after each successful sync (`markAccountSynced`),
 * so switching back to one whose recorded checksum still matches the
 * library queues nothing and resumes from its own cursor. When something did
 * change, the queued mutations carry ids derived from the account and the
 * content, so the server's receipts acknowledge the unchanged ones instead of
 * re-applying them.
 */
export async function prepareSyncForAccount(subject) {
  let state = await getSyncState();
  if (state.syncAccountSubject === subject) return state;
  const known = state.syncAccounts?.[subject];
  state.syncAccountSubject = subject;
  state.cursor = known?.cursor || "";
  if (known?.checksum === libraryChecksum(state)) {
    touched.set(state.novels, new Set());
    await saveSyncState(state);
    return state;
  }
  const linkId = (key) => `link:${subject}:${key}`;
  for (const novel of Object.values(state.novels || {})) {
    const { [HISTORY_FLOOR_FIELD]: floorRegister, ...registers } = novel.fields || {};
    const fields = Object.fromEntries(Object.entries(registers).map(([name, register]) => [name, register.value]));
    const history = Object.values(novel.chapterHistory || {}).sort((left, right) => left.readAt.wallMs - right.readAt.wallMs);
    state = enqueue(state, {
      novelId: novel.id,
      generation: novel.generation,
      type: "novel.create",
      payload: { ...fields, event: history[0] },
      mutationId: linkId(`${novel.id}:${stableHash(JSON.stringify([fields, history[0]?.id || ""]))}`)
    });
    for (const event of history.slice(1)) {
      state = enqueue(state, {
        novelId: novel.id,
        generation: novel.generation,
        type: "checkpoint.record",
        payload: { event },
        mutationId: linkId(`${novel.id}:cp:${stableHash(event.id)}`)
      });
    }
    // After the reads, so the server's newest read is above it (see acceptsHistoryFloor).
    if (floorRegister) {
      state = enqueue(state, {
        novelId: novel.id,
        generation: novel.generation,
        type: "novel.patch",
        payload: { [HISTORY_FLOOR_FIELD]: floorRegister.value },
        mutationId: linkId(`${novel.id}:floor:${stableHash(JSON.stringify(floorRegister.value))}`)
      });
    }
    if (novel.lifecycle === "deleted") {
      state = enqueue(state, {
        novelId: novel.id,
        generation: novel.generation,
        type: "novel.delete",
        payload: {},
        mutationId: linkId(`${novel.id}:del:${novel.generation}`)
      });
    }
  }
  await saveSyncState(state);
  return state;
}

/**
 * Sync's result, with whatever the library recorded while sync was on the
 * network replayed on top. `base` is the state sync started from; a pending
 * mutation it didn't have was recorded since. Mappings carry those onto the
 * server's id for a novel the push just merged.
 */
export async function mergeSyncResult(base, result, novelIdMappings = []) {
  const current = await getSyncState();
  const known = new Set(base.pendingMutations.map((item) => item.mutationId));
  const mappings = new Map(novelIdMappings.map((item) => [item.localNovelId, item.canonicalNovelId]));
  const recorded = current.pendingMutations
    .filter((item) => !known.has(item.mutationId))
    .map((item) => {
      const novelId = mappings.get(item.novelId) || item.novelId;
      return { ...item, novelId, generation: result.novels?.[novelId]?.generation || item.generation };
    });
  if (!recorded.length) return result;
  const next = applyMutationBatch(result, recorded);
  next.pendingMutations = [...result.pendingMutations, ...recorded];
  return next;
}

// Records what the linked account now holds, so a later switch back to it
// can skip the re-upload (see prepareSyncForAccount).
export async function markAccountSynced(state) {
  const next = {
    ...state,
    syncAccounts: {
      ...state.syncAccounts,
      [state.syncAccountSubject]: { cursor: state.cursor || "", checksum: libraryChecksum(state) }
    }
  };
  await saveSyncState(next);
  return next;
}

export async function hasLocalLibraryData() {
  const state = await getSyncState();
  return Object.keys(state.novels || {}).length > 0 || state.pendingMutations.length > 0;
}

export async function disconnectSyncAccount() {
  const state = await getSyncState();
  const next = { ...state, cursor: "", syncAccountSubject: "" };
  touched.set(next.novels, new Set());
  await saveSyncState(next);
  return next;
}

export function notifyPendingSync() {
  try {
    const result = globalThis.browser?.runtime?.sendMessage?.({ type: "novel-tracker:sync-pending" }) ||
      globalThis.chrome?.runtime?.sendMessage?.({ type: "novel-tracker:sync-pending" });
    result?.catch?.(() => {});
  } catch {
    // Local-only pages and tests do not have an extension runtime.
  }
}

function novelFields(input, existing, now) {
  return {
    title: String(input.title || existing?.title || "Untitled Novel").trim(),
    sourceSite: String(input.sourceSite || existing?.sourceSite || getHostname(input.lastReadChapterUrl) || "Unknown source").trim(),
    novelHomeUrl: normalizeUrl(input.novelHomeUrl ?? existing?.novelHomeUrl),
    coverImageUrl: normalizeUrl(input.coverImageUrl ?? existing?.coverImageUrl),
    status: input.status || existing?.status || "active",
    tags: normalizeTags(input.tags ?? existing?.tags),
    notes: normalizeNotes(input.notes ?? existing?.notes),
    rating: normalizeRating(input.rating ?? existing?.rating),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
}

function rawNovel(state, id) {
  return state.novels[id];
}

// Every state here was just read from storage and is owned by its caller, so
// mutations apply in place instead of copying the whole library each time.
function enqueue(state, draft) {
  return recordLocalMutation(state, createLocalMutation(state, draft));
}

function enqueueCheckpoint(state, novelId, event) {
  const raw = rawNovel(state, novelId);
  const next = enqueue(state, { novelId, generation: raw.generation, type: "checkpoint.record", payload: { event } });
  const floor = nextHistoryFloor(rawNovel(next, novelId));
  return floor
    ? enqueue(next, { novelId, generation: raw.generation, type: "novel.patch", payload: { [HISTORY_FLOOR_FIELD]: floor } })
    : next;
}

export function normalizeChapterHistory(history) {
  if (!Array.isArray(history)) {
    return [];
  }

  const seen = new Map();
  for (const entry of history) {
    const url = normalizeUrl(entry?.url);
    if (!url) {
      continue;
    }

    seen.set(entry.id ? "id:" + entry.id : url, {
      // Keep an event's id so re-importing a backup does not duplicate it.
      ...(entry?.id ? { id: String(entry.id) } : {}),
      url,
      label: String(entry?.label || "").trim(),
      readAt: String(entry?.readAt || "").trim() || new Date().toISOString()
    });
  }

  return [...seen.values()];
}

/**
 * Saves a chapter read straight from a page, with no form to review it (the
 * keyboard shortcut and context menu). Like the popup, a novel that is
 * already tracked keeps its stored novel page and cover: chapter pages often
 * carry no cover or a site logo, and a generic page's "novel page" is just
 * the chapter itself.
 */
export async function saveChapterFromPage(metadata) {
  const candidate = buildSaveCandidate(metadata);
  const state = await getSyncState();
  const novels = materializeNovels(state);
  const existing = findExistingNovelForSave(novels, candidate);
  if (existing) {
    candidate.novelHomeUrl = existing.novelHomeUrl || candidate.novelHomeUrl;
    candidate.coverImageUrl = existing.coverImageUrl || candidate.coverImageUrl;
  }
  return upsertInLibrary(state, novels, candidate);
}

const MAX_TAG_LENGTH = 40;
const MAX_TAGS = 20;
const MAX_NOTES_LENGTH = 4000;

export function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  const seen = new Set();
  const tags = [];

  for (const raw of list) {
    const tag = String(raw || "").trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LENGTH);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }

  return tags;
}

export function normalizeNotes(value) {
  return String(value || "").trim().slice(0, MAX_NOTES_LENGTH);
}

export function normalizeRating(value) {
  const rating = Math.round(Number(value));
  if (!Number.isFinite(rating) || rating < 0) return 0;
  return Math.min(rating, 5);
}

export async function getNovels() {
  return materializeNovels(await getSyncState());
}

export async function upsertNovel(input) {
  const state = await getSyncState();
  return upsertInLibrary(state, materializeNovels(state), input);
}

async function upsertInLibrary(state, novels, input) {
  const now = new Date().toISOString();
  const existing = findExistingNovelForSave(novels, input);
  const novelId = existing?.id || globalThis.crypto.randomUUID();
  const raw = rawNovel(state, novelId);
  const fields = novelFields(input, existing, now);
  const event = toEvent({
    url: input.lastReadChapterUrl,
    label: input.lastReadChapterLabel,
    readAt: now,
    source: "manual"
  }, novelId, Date.now(), state.deviceId);
  state = enqueue(state, {
    novelId,
    generation: raw?.generation || 1,
    type: existing ? "novel.patch" : "novel.create",
    payload: existing ? fields : { ...fields, event }
  });
  if (existing && normalizeUrl(existing.lastReadChapterUrl) !== event.url) {
    state = enqueueCheckpoint(state, novelId, event);
  }
  await saveSyncState(state);
  notifyPendingSync();
  return materializeNovel(rawNovel(state, novelId));
}

export async function autoUpdateNovelProgress(input) {
  let state = await getSyncState();
  const novels = materializeNovels(state);
  const existing = findExistingNovelForSave(novels, input);
  if (!existing) {
    return { updated: false, reason: "not-tracked" };
  }

  if (!matchesSavedChapterPattern(existing, input)) {
    return { updated: false, reason: "not-chapter-like", novel: existing };
  }

  const nextChapterUrl = normalizeUrl(input.lastReadChapterUrl);
  const nextHomeUrl = normalizeUrl(input.novelHomeUrl);
  const currentChapterUrl = normalizeUrl(existing.lastReadChapterUrl);
  const currentHomeUrl = normalizeUrl(existing.novelHomeUrl);

  if (
    nextChapterUrl === currentChapterUrl &&
    (!nextHomeUrl || nextHomeUrl === currentHomeUrl)
  ) {
    return { updated: false, reason: "unchanged", novel: existing };
  }

  const now = new Date().toISOString();
  const raw = rawNovel(state, existing.id);
  state = enqueue(state, {
    novelId: existing.id,
    generation: raw.generation,
    type: "novel.patch",
    payload: novelFields({
      ...input,
      novelHomeUrl: nextHomeUrl || currentHomeUrl,
      // A chapter may omit the cover or advertise a generic site image.
      coverImageUrl: existing.coverImageUrl || input.coverImageUrl
    }, existing, now)
  });
  const event = toEvent({
    url: nextChapterUrl,
    label: input.lastReadChapterLabel || existing.lastReadChapterLabel,
    readAt: now,
    source: "auto"
  }, existing.id, Date.now(), state.deviceId);
  state = enqueueCheckpoint(state, existing.id, event);
  await saveSyncState(state);
  notifyPendingSync();
  const updatedNovel = materializeNovel(rawNovel(state, existing.id));
  return { updated: true, reason: "progress-updated", novel: updatedNovel };
}

export async function updateNovel(id, patch) {
  let state = await getSyncState();
  const raw = rawNovel(state, id);
  if (!raw || raw.id !== id) return;
  const existing = materializeNovel(raw);
  if (!existing) return;
  const now = new Date().toISOString();
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.patch", payload: novelFields(patch, existing, now) });
  if (normalizeUrl(patch.lastReadChapterUrl) && normalizeUrl(patch.lastReadChapterUrl) !== normalizeUrl(existing.lastReadChapterUrl)) {
    const event = toEvent({ url: patch.lastReadChapterUrl, label: patch.lastReadChapterLabel, readAt: now }, id, Date.now(), state.deviceId);
    state = enqueueCheckpoint(state, id, event);
  }
  await saveSyncState(state);
  notifyPendingSync();
}

/** The novel a chapter URL belongs to: its current chapter or one in its history. */
export function findNovelByChapterUrl(url, novels) {
  const target = normalizeUrl(url);
  if (!target) return null;
  return novels.find((novel) =>
    normalizeUrl(novel.lastReadChapterUrl) === target ||
    (novel.chapterHistory || []).some((entry) => normalizeUrl(entry.url) === target)) || null;
}

// Where in the current chapter the reader stopped: the top visible paragraph's
// index and text hash (which survive ads shifting the layout), and the scroll
// fraction as a last resort. Only the novel's current chapter has one.
export function readingPositionFrom(input, url) {
  const fraction = Number(input?.fraction);
  const paragraph = Number(input?.paragraph);
  return {
    url,
    paragraph: Number.isInteger(paragraph) && paragraph >= 0 && paragraph < 100_000 ? paragraph : -1,
    hash: /^[0-9a-f]{1,16}$/.test(String(input?.hash || "")) ? String(input.hash) : "",
    fraction: Number.isFinite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 1000 : 0
  };
}

// Only each novel's head read is compared, without materializing the library.
function novelReadingAt(state, url) {
  if (!url) return null;
  for (const raw of Object.values(state.novels)) {
    if (raw.lifecycle === "deleted") continue;
    const head = raw.chapterHistory?.[raw.headCheckpointId]?.url || raw.fields?.lastReadChapterUrl?.value;
    if (head && normalizeUrl(head) === url) return materializeNovel(raw);
  }
  return null;
}

export async function saveReadingPosition(input) {
  let state = await getSyncState();
  const url = normalizeUrl(input?.url);
  const novel = novelReadingAt(state, url);
  if (!novel) return { updated: false, reason: "not-current-chapter" };
  const position = readingPositionFrom(input, url);
  const current = novel.readingPosition;
  // A sub-1% move isn't worth a synced mutation.
  if (current?.url === url && Math.abs(Number(current.fraction) - position.fraction) < 0.01) return { updated: false, reason: "unchanged" };
  state = enqueue(state, { novelId: novel.id, generation: rawNovel(state, novel.id).generation, type: "novel.patch", payload: { readingPosition: position } });
  await saveSyncState(state);
  return { updated: true };
}

export async function getReadingPosition(input) {
  const url = normalizeUrl(input?.url);
  const position = novelReadingAt(await getSyncState(), url)?.readingPosition;
  return position?.url === url ? position : null;
}

/** Shows `id` as part of `aliasOf`'s card, or on its own again when `aliasOf` is empty. */
export async function linkNovel(id, aliasOf) {
  let state = await getSyncState();
  const raw = rawNovel(state, id);
  const novels = materializeNovels(state);
  if (!raw || !novels.some((novel) => novel.id === id)) return { updated: false, reason: "not-found" };
  const target = String(aliasOf || "");
  if (target && !canLink(id, target, novels)) return { updated: false, reason: "would-loop" };
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.patch", payload: { aliasOf: target } });
  await saveSyncState(state);
  notifyPendingSync();
  return { updated: true };
}

export async function deleteNovel(id) {
  let state = await getSyncState();
  const raw = rawNovel(state, id);
  if (!raw || raw.lifecycle === "deleted") return;
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.delete", payload: {} });
  await saveSyncState(state);
  notifyPendingSync();
}

export async function restoreNovel(id) {
  let state = await getSyncState();
  const raw = rawNovel(state, id);
  if (!raw || raw.lifecycle !== "deleted") return;
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.restore", payload: {} });
  await saveSyncState(state);
  notifyPendingSync();
}

// Offer a restore only until a day before the tombstone could be purged, so
// a Restore never reaches a server that has already dropped the novel.
const RESTORE_SAFETY_MS = 24 * 60 * 60 * 1000;

/**
 * Deleted novels that can still be restored, newest deletion first.
 *
 * Timed from the delete's own clock (the same on every device), not from
 * when this device happened to apply it: a device that pulls a delete late
 * would otherwise offer it for longer than the server keeps it. Tombstones
 * with no fields (a delete for a novel this device never saw) are left out.
 */
function deletedNovelsFrom(state, now = Date.now()) {
  return Object.values(state.novels)
    .filter((novel) => novel.lifecycle === "deleted" && Object.keys(novel.fields || {}).length)
    .map((novel) => {
      const deletedAtMs = Number(novel.deletedAt?.wallMs) || Number(novel.deletedAtMs) || now;
      return {
        ...materializeNovel({ ...novel, lifecycle: "active" }),
        deletedAt: new Date(deletedAtMs).toISOString(),
        purgeAt: new Date(deletedAtMs + TOMBSTONE_RETENTION_MS - RESTORE_SAFETY_MS).toISOString()
      };
    })
    .filter((novel) => Date.parse(novel.purgeAt) > now)
    .sort((left, right) => right.deletedAt.localeCompare(left.deletedAt));
}

export async function getDeletedNovels() {
  return deletedNovelsFrom(await getSyncState());
}

/** Active and restorable novels from a single read of the library. */
export async function getLibraryView() {
  const state = await getSyncState();
  return { novels: materializeNovels(state), deleted: deletedNovelsFrom(state) };
}
