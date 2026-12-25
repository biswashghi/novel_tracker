import {
  applyMutationBatch,
  compareClocks,
  createLocalMutation,
  HISTORY_FLOOR_FIELD,
  libraryChecksum,
  materializeNovel,
  materializeNovels,
  nextHistoryFloor,
  stableHash,
  TOMBSTONE_RETENTION_MS
} from "./sync-core.js";
import { buildSaveCandidate, findExistingNovelForSave, getHostname, matchesSavedChapterPattern, normalizeUrl } from "./novel-matching.js";
import { MAX_SYNC_ID_LENGTH } from "./sync-policy.js";
import { activeRejections, recoveryCopies, remapMutation } from "./sync-reconcile.js";
import { canLink } from "./linked-novels.js";
import { isWorkNavigation } from "../sites/identity.js";

import {
  getSyncState, saveSyncState, recordLocalMutation, toEvent, unchangedNovels, useBaseline
} from "./library-store.js";
export { getSyncState, saveSyncState, isLibraryStorageKey, recordLocalMutation, toEvent, normalizeChapterHistory } from "./library-store.js";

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
  const state = await getSyncState();
  if (state.syncAccountSubject === subject) return state;
  const known = state.syncAccounts?.[subject];
  state.syncAccountSubject = subject;
  state.cursor = known?.cursor || "";
  state.libraryId = known?.libraryId || "";
  if (state.pendingMutations.length || state.rejectedChanges?.length || known?.checksum !== libraryChecksum(state)) {
    queueLibrary(state, subject);
  }
  unchangedNovels(state);
  await saveSyncState(state);
  return state;
}

function fieldGroups(registers) {
  // Each v1 mutation carries one clock. Bootstrap identity at the earliest
  // field time, then send later edits at their actual times, never sign-in time.
  const groups = [];
  const entries = Object.entries(registers).sort(([, a], [, b]) => compareClocks(a.clock, b.clock));
  for (const [name, { value, clock }] of entries) {
    if (!groups.length || compareClocks(clock, groups.at(-1).clock)) groups.push({ clock, payload: {} });
    groups.at(-1).payload[name] = value;
  }
  if (!groups.length) groups.push({ payload: {} });
  for (const key of ["title", "sourceSite", "novelHomeUrl", "lastReadChapterUrl", "lastReadChapterLabel"]) {
    if (registers[key]) groups[0].payload[key] = registers[key].value;
  }
  return groups;
}

// First link and recovery after an explicit cloud reset both start from the
// latest library. Old queued edits belong to a different destination.
export function queueLibrary(state, subject) {
  state.pendingMutations = [];
  if (state.rejectedChanges?.length) {
    state.recoveryChanges = recoveryCopies(state.recoveryChanges, state.rejectedChanges);
  }
  state.rejectedChanges = [];
  const links = [];
  function linkId(key) {
    const id = `link:${subject}:${key}`;
    return id.length <= MAX_SYNC_ID_LENGTH ? id : `link:${stableHash(id)}`;
  }
  // These values are already in the library. Applying them again would
  // re-date every field and change which edit wins against remote updates.
  function queue({ clock, ...draft }) {
    const mutation = createLocalMutation(state, draft);
    state.clock = mutation.clock;
    state.pendingMutations.push(clock ? { ...mutation, clock } : mutation);
  }
  for (const novel of Object.values(state.novels || {})) {
    const { [HISTORY_FLOOR_FIELD]: floorRegister, aliasOf, ...registers } = novel.fields || {};
    const { id: novelId, generation } = novel;
    if (aliasOf) {
      links.push({ novelId, generation, type: "novel.patch", clock: aliasOf.clock, payload: { aliasOf: aliasOf.value },
        mutationId: linkId(`${novelId}:link:${stableHash(JSON.stringify(aliasOf))}`) });
    }
    const history = Object.values(novel.chapterHistory || {}).sort((a, b) => compareClocks(a.readAt, b.readAt));
    const [first, ...later] = fieldGroups(registers);
    queue({
      novelId, generation, type: "novel.create", ...first,
      mutationId: linkId(`${novelId}:${stableHash(JSON.stringify([first, history[0]?.id || ""]))}`)
    });
    for (const group of later) {
      queue({ novelId, generation, type: "novel.patch", ...group,
        mutationId: linkId(`${novelId}:fields:${stableHash(JSON.stringify(group))}`) });
    }
    for (const event of history) {
      queue({
        novelId,
        generation,
        // A read is dated by its mutation's clock, so it keeps its own.
        clock: event.readAt,
        type: "checkpoint.record",
        payload: { event },
        mutationId: linkId(`${novel.id}:cp:${stableHash(event.id)}`)
      });
    }
    // After the reads, so the server's newest read is above it (see acceptsHistoryFloor).
    if (floorRegister) {
      queue({
        novelId,
        generation,
        type: "novel.patch",
        clock: floorRegister.clock,
        payload: { [HISTORY_FLOOR_FIELD]: floorRegister.value },
        mutationId: linkId(`${novel.id}:floor:${stableHash(JSON.stringify(floorRegister.value))}`)
      });
    }
    if (novel.lifecycle === "deleted") {
      queue({
        novelId,
        generation,
        type: "novel.delete",
        clock: novel.deletedAt,
        payload: {},
        mutationId: linkId(`${novel.id}:del:${novel.generation}`)
      });
    }
  }
  for (const link of links) queue(link);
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
    .map((item) => remapMutation(item, mappings));
  // A reader can correct a rejected edit during either network request.
  // Retire only failures they reviewed, keeping fresh server rejections.
  if (base.rejectedChanges?.length) {
    const resolved = new Set(base.rejectedChanges.map(({ mutation }) => mutation.mutationId));
    for (const { mutation } of current.rejectedChanges || []) resolved.delete(mutation.mutationId);
    result = { ...result, rejectedChanges: (result.rejectedChanges || []).filter(
      ({ mutation }) => !resolved.has(mutation.mutationId)) };
  }
  if (current.recoveryChanges) {
    result = { ...result, recoveryChanges: current.recoveryChanges.map((copy) => remapMutation(copy, mappings)) };
  }
  if (!recorded.length) return useBaseline(result, current);
  const next = applyMutationBatch(result, recorded, { preserveOrder: true });
  next.pendingMutations = [...result.pendingMutations, ...recorded];
  return useBaseline(next, current);
}

// Records what the linked account now holds, so a later switch back to it
// can skip the re-upload (see prepareSyncForAccount).
export async function markAccountSynced(state) {
  if (state.pendingMutations.length || activeRejections(state).length) {
    await saveSyncState(state);
    return state;
  }
  const next = {
    ...state,
    syncAccounts: {
      ...state.syncAccounts,
      [state.syncAccountSubject]: { cursor: state.cursor || "", libraryId: state.libraryId || "", checksum: libraryChecksum(state) }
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
  unchangedNovels(next);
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

function changedFields(input, existing) {
  const fields = novelFields(input, existing, existing.updatedAt);
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
    key !== "createdAt" && key !== "updatedAt" && Object.hasOwn(input, key) &&
    JSON.stringify(value) !== JSON.stringify(existing[key] ?? "")));
}

function rawNovel(state, id) {
  return state.novels[id];
}

// Every state here was just read from storage and is owned by its caller, so
// mutations apply in place instead of copying the whole library each time.
function enqueue(state, { clock, ...draft }) {
  const mutation = createLocalMutation(state, draft);
  return recordLocalMutation(state, clock ? { ...mutation, clock } : mutation);
}

function enqueueCheckpoint(state, novelId, event, clock) {
  const raw = rawNovel(state, novelId);
  const next = enqueue(state, { novelId, generation: raw.generation, clock, type: "checkpoint.record", payload: { event } });
  const floor = nextHistoryFloor(rawNovel(next, novelId));
  return floor
    ? enqueue(next, { novelId, generation: raw.generation, type: "novel.patch", payload: { [HISTORY_FLOOR_FIELD]: floor } })
    : next;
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
  const novels = materializeNovels(state, { includeHistory: false });
  const existing = findExistingNovelForSave(novels, candidate);
  if (existing) {
    candidate.novelHomeUrl = existing.novelHomeUrl || candidate.novelHomeUrl;
    candidate.coverImageUrl = existing.coverImageUrl || candidate.coverImageUrl;
    // Typed in the share menu for a page that couldn't be read.
    if (metadata.titleTyped) candidate.title = existing.title;
  } else if (metadata.readAt && deletedSince(state, candidate, Date.parse(metadata.readAt))) {
    return { updated: false, reason: "deleted" };
  }
  candidate.readAt = metadata.readAt;
  candidate.isChapterPage = metadata.isChapterPage;
  return upsertInLibrary(state, novels, candidate);
}

// A chapter shared before its novel was deleted must not bring it back.
function deletedSince(state, candidate, readAt) {
  const deleted = Object.values(state.novels)
    .filter((novel) => novel.lifecycle === "deleted" && Number(novel.deletedAt?.wallMs) >= readAt)
    .map((novel) => materializeNovel({ ...novel, lifecycle: "active" }));
  return Boolean(findExistingNovelForSave(deleted, candidate));
}

const MAX_TAG_LENGTH = 40;
const MAX_TAGS = 20;
export const MAX_NOTES_LENGTH = 4000;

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
  return upsertInLibrary(state, materializeNovels(state, { includeHistory: false }), input);
}

async function upsertInLibrary(state, novels, input) {
  // A chapter shared to the app is saved here later, but was read at `readAt`.
  const shared = Date.parse(input.readAt || "") <= Date.now();
  const now = new Date(shared ? input.readAt : Date.now()).toISOString();
  const existing = findExistingNovelForSave(novels, input);
  const novelId = existing?.id || globalThis.crypto.randomUUID();
  const raw = rawNovel(state, novelId);
  const fields = existing ? changedFields(input, existing) : novelFields(input, existing, now);
  const event = toEvent({
    url: input.lastReadChapterUrl,
    label: input.lastReadChapterLabel,
    readAt: now,
    source: "manual"
  }, novelId, Date.now(), state.deviceId);
  // A work saved before reading begins needs a link, but should not count
  // as a chapter in history, reading stats or the activity calendar.
  const navigation = input.isChapterPage === false || isWorkNavigation(event.url, existing?.novelHomeUrl || fields.novelHomeUrl);
  if (!existing) {
    if (navigation) {
      fields.lastReadChapterUrl = event.url;
      fields.lastReadChapterLabel = event.label;
    } else {
      fields.event = event;
    }
  }
  const clock = shared ? event.readAt : undefined;
  if (Object.keys(fields).length) state = enqueue(state, {
    novelId,
    generation: raw?.generation || 1,
    clock,
    type: existing ? "novel.patch" : "novel.create",
    payload: fields
  });
  if (existing && !navigation && (!raw.headCheckpointId || normalizeUrl(existing.lastReadChapterUrl) !== event.url)) {
    state = enqueueCheckpoint(state, novelId, event, clock);
  }
  await saveSyncState(state);
  notifyPendingSync();
  return materializeNovel(rawNovel(state, novelId));
}

export async function autoUpdateNovelProgress(input) {
  let state = await getSyncState();
  const novels = materializeNovels(state, { includeHistory: false });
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
    rawNovel(state, existing.id).headCheckpointId && nextChapterUrl === currentChapterUrl &&
    (!nextHomeUrl || nextHomeUrl === currentHomeUrl)
  ) {
    return { updated: false, reason: "unchanged", novel: existing };
  }

  const now = new Date().toISOString();
  const raw = rawNovel(state, existing.id);
  const repairs = {};
  if (nextHomeUrl && nextHomeUrl !== currentHomeUrl) repairs.novelHomeUrl = nextHomeUrl;
  if (!existing.coverImageUrl && normalizeUrl(input.coverImageUrl)) repairs.coverImageUrl = normalizeUrl(input.coverImageUrl);
  if (Object.keys(repairs).length) {
    enqueue(state, { novelId: existing.id, generation: raw.generation, type: "novel.patch", payload: repairs });
  }
  const event = toEvent({
    url: nextChapterUrl,
    label: input.lastReadChapterLabel || existing.lastReadChapterLabel,
    readAt: now,
    source: "auto"
  }, existing.id, Date.now(), state.deviceId);
  if (!raw.headCheckpointId || nextChapterUrl !== currentChapterUrl) state = enqueueCheckpoint(state, existing.id, event);
  await saveSyncState(state);
  notifyPendingSync();
  const updatedNovel = materializeNovel(rawNovel(state, existing.id));
  return { updated: true, reason: "progress-updated", novel: updatedNovel };
}

export async function updateNovel(id, patch, expectedHead, expectedGeneration) {
  const state = await getSyncState();
  const raw = state.novels[id];
  const existing = materializeNovel(raw);
  if (!existing) throw new Error("This book is no longer in the library.");
  if (expectedGeneration !== undefined && expectedGeneration !== raw.generation) {
    throw new Error("This book was restored. Reopen the editor to review your changes.");
  }
  for (const [field, label] of [["novelHomeUrl", "novel home"], ["coverImageUrl", "cover image"]]) {
    if (patch[field] && !normalizeUrl(patch[field])) throw new Error(`Use a valid HTTP or HTTPS ${label} URL.`);
  }
  const fields = changedFields(patch, existing);
  if (Object.hasOwn(patch, "aliasOf")) {
    if (patch.aliasOf && !canLink(id, patch.aliasOf, materializeNovels(state, { includeHistory: false }))) {
      throw new Error("The selected book is missing or would create a circular link.");
    }
    fields.aliasOf = patch.aliasOf || "";
  }
  const editsBookmark = Object.hasOwn(patch, "lastReadChapterUrl") || Object.hasOwn(patch, "lastReadChapterLabel");
  if (editsBookmark && expectedHead !== undefined && expectedHead !== (raw.headCheckpointId || "")) {
    throw new Error("Your bookmark moved while you were editing. Reopen the editor to change the current chapter.");
  }
  const url = normalizeUrl(patch.lastReadChapterUrl);
  if (Object.hasOwn(patch, "lastReadChapterUrl") && !url) throw new Error("Use a valid HTTP or HTTPS chapter URL.");
  const moved = url && url !== normalizeUrl(existing.lastReadChapterUrl);
  if (!moved && Object.hasOwn(patch, "lastReadChapterLabel")) {
    const label = String(patch.lastReadChapterLabel || "").trim();
    if (raw.headCheckpointId) fields.chapterLabelOverride = { eventId: raw.headCheckpointId, label };
    else fields.lastReadChapterLabel = label;
  }
  if (Object.keys(fields).length) {
    enqueue(state, { novelId: id, generation: raw.generation, type: "novel.patch", payload: fields });
  }
  if (moved) {
    const event = toEvent({ url, label: patch.lastReadChapterLabel, readAt: new Date().toISOString() }, id, Date.now(), state.deviceId);
    enqueueCheckpoint(state, id, event);
  }
  retryEditedChanges(state, id, fields);
  await saveSyncState(state);
  notifyPendingSync();
  return { updated: true };
}

// Retry quarantined edits explicitly when the user saves that book. Replace
// only the rejected values they corrected and leave historical clocks intact.
function retryEditedChanges(state, id, fields) {
  const failures = state.rejectedChanges?.filter(({ mutation }) => mutation.novelId === id);
  if (!failures?.length) return;
  // A save on the restored generation is a new decision. Never reissue
  // earlier lifecycle operations against it, even after explicit review.
  const stale = failures.filter(({ reason }) => reason === "stale-generation");
  if (stale.length) state.recoveryChanges = recoveryCopies(state.recoveryChanges, stale);
  const retry = failures.filter(({ reason }) => reason !== "stale-generation").map(({ mutation }) => {
    const payload = { ...mutation.payload };
    for (const key of Object.keys(fields)) {
      if (Object.hasOwn(payload, key)) payload[key] = fields[key];
    }
    return { ...mutation, payload, mutationId: globalThis.crypto.randomUUID() };
  });
  state.pendingMutations.unshift(...retry);
  state.rejectedChanges = state.rejectedChanges.filter(({ mutation }) => mutation.novelId !== id);
}

/** The novel a chapter URL belongs to: its current chapter or one in its history. */
export function findNovelByChapterUrl(url, novels) {
  const target = normalizeUrl(url);
  if (!target) return null;
  return novels.find((novel) =>
    normalizeUrl(novel.lastReadChapterUrl) === target ||
    (novel.chapterHistory || []).some((entry) => normalizeUrl(entry.url) === target)) || null;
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
  if (!raw || raw.lifecycle === "deleted") return { updated: false };
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.delete", payload: {} });
  await saveSyncState(state);
  notifyPendingSync();
}

export async function restoreNovel(id) {
  let state = await getSyncState();
  const raw = rawNovel(state, id);
  if (!raw || raw.lifecycle !== "deleted") return { updated: false };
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
        restoreUntil: new Date(deletedAtMs + TOMBSTONE_RETENTION_MS - RESTORE_SAFETY_MS).toISOString()
      };
    })
    .filter((novel) => Date.parse(novel.restoreUntil) > now)
    .sort((left, right) => right.deletedAt.localeCompare(left.deletedAt));
}

export async function getDeletedNovels() {
  return deletedNovelsFrom(await getSyncState());
}

/** Active and restorable novels from a single read of the library. */
export async function getLibraryView() {
  const state = await getSyncState();
  const issues = new Map(activeRejections(state).map(({ mutation, reason }) => [mutation.novelId, reason]));
  const novels = materializeNovels(state).map((novel) => ({
    ...novel, headId: state.novels[novel.id].headCheckpointId || "",
    generation: state.novels[novel.id].generation, syncIssue: issues.get(novel.id)
  }));
  return { novels, deleted: deletedNovelsFrom(state) };
}
