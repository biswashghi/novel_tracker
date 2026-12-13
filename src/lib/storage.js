import { sameSiteWork, isSiteChapter } from "../sites/identity.js";
import {
  applyMutation,
  applyMutationBatch,
  belongToDifferentNovels,
  comparableNovelHome,
  createSyncState,
  enqueueLocalMutation,
  HISTORY_FLOOR_FIELD,
  libraryChecksum,
  matchesNovelIdentity,
  materializeNovel,
  materializeNovels,
  nextHistoryFloor,
  pickKnownFields,
  purgeExpiredTombstones,
  stableHash,
  TOMBSTONE_RETENTION_MS,
  tickClock
} from "./sync-core.js";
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
// before every write (see background.js).
let storedNovelJson = new Map();
const IMPORT_VERSION = 1;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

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

function toEvent(entry, novelId, index, deviceId) {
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
  storedNovelJson = new Map();
  for (const id of novelIds) {
    const novel = stored[novelKey(id)];
    // A reader can land between the writer's set and its removal of a novel.
    if (!novel) continue;
    novels[id] = novel;
    storedNovelJson.set(id, JSON.stringify(novel));
  }
  return { ...index, novels };
}

export async function getSyncState() {
  const storage = getStorageArea();
  const { [LIBRARY_INDEX_KEY]: index } = await storage.get([LIBRARY_INDEX_KEY]);
  if (index?.version) {
    return purgeExpiredTombstones(await readLibrary(storage, index));
  }

  storedNovelJson = new Map();
  const result = await storage.get([SYNC_STORAGE_KEY, STORAGE_KEY]);
  const migrated = async (state) => {
    await saveSyncState(state);
    if (result[SYNC_STORAGE_KEY] || result[STORAGE_KEY]) await storage.remove?.([SYNC_STORAGE_KEY, STORAGE_KEY]);
    return state;
  };
  if (result[SYNC_STORAGE_KEY]?.version) {
    return purgeExpiredTombstones(await migrated(result[SYNC_STORAGE_KEY]));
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
    state = applyMutation(state, mutation);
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
      state = applyMutation(state, historyMutation);
      state.pendingMutations.push(historyMutation);
    }
  }
  return migrated(state);
}

export async function saveSyncState(state) {
  const storage = getStorageArea();
  const { novels = {}, ...index } = state;
  const written = new Map(Object.entries(novels).map(([id, novel]) => [id, JSON.stringify(novel)]));
  const changes = { [LIBRARY_INDEX_KEY]: { ...index, novelIds: [...written.keys()] } };
  for (const [id, json] of written) {
    if (storedNovelJson.get(id) !== json) changes[novelKey(id)] = novels[id];
  }
  const removed = [...storedNovelJson.keys()].filter((id) => !written.has(id)).map(novelKey);
  // Index and changed novels in one set, so the writer never reads a mix.
  await storage.set(changes);
  storedNovelJson = written;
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
  await saveSyncState(next);
  return next;
}

function notifyPendingSync() {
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

function enqueue(state, draft, now) {
  return enqueueLocalMutation(state, draft, { now }).state;
}

function enqueueCheckpoint(state, novelId, event) {
  const raw = rawNovel(state, novelId);
  const next = enqueue(state, { novelId, generation: raw.generation, type: "checkpoint.record", payload: { event } });
  const floor = nextHistoryFloor(rawNovel(next, novelId));
  return floor
    ? enqueue(next, { novelId, generation: raw.generation, type: "novel.patch", payload: { [HISTORY_FLOOR_FIELD]: floor } })
    : next;
}

function normalizeText(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function hasRequiredNovelIdentity(input) {
  return Boolean(
    normalizeUrl(input?.lastReadChapterUrl) ||
    (String(input?.title || "").trim() && String(input?.sourceSite || "").trim())
  );
}

function normalizeChapterHistory(history) {
  if (!Array.isArray(history)) {
    return [];
  }

  const seen = new Map();
  for (const entry of history) {
    const url = normalizeUrl(entry?.url);
    if (!url) {
      continue;
    }

    seen.set(url, {
      // Keep an event's id so re-importing a backup does not duplicate it.
      ...(entry?.id ? { id: String(entry.id) } : {}),
      url,
      label: String(entry?.label || "").trim(),
      readAt: String(entry?.readAt || "").trim() || new Date().toISOString()
    });
  }

  return [...seen.values()];
}

function getUrlParts(url) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname
      .split("/")
      .map((segment) => segment.trim().toLowerCase())
      .filter(Boolean);

    return {
      hostname: parsed.hostname.replace(/^www\./, ""),
      segments
    };
  } catch {
    return {
      hostname: "",
      segments: []
    };
  }
}

function looksNumeric(value) {
  return /^[0-9]+$/.test(value);
}

function looksChapterSlug(value) {
  return /(^|[-_])(chapter|chap|ch|episode|ep|prologue|epilogue|volume|vol|book|part)([-_]*\d+|[-_]|$)/i.test(value);
}

function segmentShape(segment) {
  if (!segment) {
    return "empty";
  }

  if (looksChapterSlug(segment)) {
    return "chapter";
  }

  if (looksNumeric(segment)) {
    return "number";
  }

  if (/^[a-z-]+$/.test(segment)) {
    return "slug";
  }

  if (/^[a-z0-9-]+$/.test(segment)) {
    return "mixed";
  }

  return "other";
}

function pathStartsWith(path, prefix) {
  if (!prefix.length || path.length < prefix.length) {
    return false;
  }

  return prefix.every((segment, index) => path[index] === segment);
}

function countSharedPrefix(left, right) {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function isNumericChildOfHome(url, novelHomeUrl) {
  const chapter = getUrlParts(url);
  const home = getUrlParts(novelHomeUrl);
  const chapterId = chapter.segments[chapter.segments.length - 1] || "";

  return (
    Boolean(chapter.hostname) &&
    chapter.hostname === home.hostname &&
    chapter.segments.length === home.segments.length + 1 &&
    pathStartsWith(chapter.segments, home.segments) &&
    /^\d+(?:\.\d+)?$/.test(chapterId)
  );
}

function hasChapterSignal(url, label, novelHomeUrl = "") {
  const normalizedLabel = normalizeText(label);
  const { segments } = getUrlParts(url);

  return (
    /(^|[^a-z])(chapter|chap|ch|episode|ep|prologue|epilogue|volume|vol|book|part)([^a-z]|$)/i.test(normalizedLabel) ||
    segments.some((segment) => looksChapterSlug(segment)) ||
    segments.some((segment) => /\d/.test(segment) && segment.includes("-")) ||
    isNumericChildOfHome(url, novelHomeUrl)
  );
}

export function isLikelyChapterPage(input) {
  return input?.isChapterPage !== false && (isSiteChapter(input?.lastReadChapterUrl) || hasChapterSignal(input?.lastReadChapterUrl, input?.lastReadChapterLabel, input?.novelHomeUrl));
}

function hasSameNovelHome(savedNovel, incoming) {
  const savedHome = comparableNovelHome(savedNovel);
  return Boolean(savedHome && savedHome === comparableNovelHome(incoming));
}

function matchesSavedChapterPattern(savedNovel, incoming) {
  const savedChapter = getUrlParts(savedNovel.lastReadChapterUrl);
  const incomingChapter = getUrlParts(incoming.lastReadChapterUrl);
  const novelHome = getUrlParts(savedNovel.novelHomeUrl);

  if (incoming.isChapterPage === false) return false;
  const sameWork = sameSiteWork(savedNovel, incoming);
  if (sameWork === false) return false;
  if (sameWork && isSiteChapter(incoming.lastReadChapterUrl) && isSiteChapter(savedNovel.lastReadChapterUrl)) {
    return true;
  }
  if (!savedChapter.hostname || savedChapter.hostname !== incomingChapter.hostname) {
    return false;
  }

  if (!hasChapterSignal(savedNovel.lastReadChapterUrl, savedNovel.lastReadChapterLabel, savedNovel.novelHomeUrl)) {
    return false;
  }

  if (!hasChapterSignal(
    incoming.lastReadChapterUrl,
    incoming.lastReadChapterLabel,
    incoming.novelHomeUrl || savedNovel.novelHomeUrl
  )) {
    return false;
  }

  // Both chapters name the same novel page, so their URLs need not share a
  // shape (Wattpad parts are /<partId>-<slug> with nothing in common).
  if (hasSameNovelHome(savedNovel, incoming)) {
    return true;
  }

  const sharedPrefix = countSharedPrefix(savedChapter.segments, incomingChapter.segments);
  const requiredPrefix = Math.min(
    Math.max(savedChapter.segments.length - 1, 1),
    Math.max(incomingChapter.segments.length - 1, 1)
  );

  const followsNovelRoot =
    novelHome.segments.length > 0 &&
    pathStartsWith(savedChapter.segments, novelHome.segments.slice(0, Math.min(2, novelHome.segments.length))) &&
    pathStartsWith(incomingChapter.segments, novelHome.segments.slice(0, Math.min(2, novelHome.segments.length)));

  const shapeMatches =
    savedChapter.segments.length === incomingChapter.segments.length &&
    savedChapter.segments.every((segment, index) => {
      const savedShape = segmentShape(segment);
      const incomingShape = segmentShape(incomingChapter.segments[index]);
      return savedShape === incomingShape || (savedShape === "chapter" && incomingShape === "mixed");
    });

  return (
    sharedPrefix >= requiredPrefix ||
    (followsNovelRoot && sharedPrefix >= Math.min(2, savedChapter.segments.length, incomingChapter.segments.length)) ||
    (shapeMatches && sharedPrefix >= Math.max(1, requiredPrefix - 1))
  );
}

function findTrackedNovelForAutoUpdate(novels, incoming) {
  const directMatch = novels.find((novel) => matchesNovel(novel, incoming));
  if (directMatch) {
    return directMatch;
  }

  return novels.find((novel) => {
    return (
      normalizeText(novel.sourceSite) === normalizeText(incoming.sourceSite) &&
      !belongToDifferentNovels(novel, incoming) &&
      matchesSavedChapterPattern(novel, incoming)
    );
  });
}

/**
 * The canonical "is this page already tracked?" answer: exact identity match,
 * then a chapter-pattern match gated on the page looking like a chapter.
 *
 * Exported because the popup preview has to ask the identity question exactly
 * the way saving answers it — a looser preview matcher used to announce "New
 * novel detected" right before the save merged into an existing entry.
 */
export function findExistingNovelForSave(novels, incoming) {
  const directMatch = novels.find((novel) => matchesNovel(novel, incoming));
  if (directMatch) {
    return directMatch;
  }

  if (!isLikelyChapterPage(incoming)) {
    return undefined;
  }

  return novels.find((novel) => {
    return (
      normalizeText(novel.sourceSite) === normalizeText(incoming.sourceSite) &&
      !belongToDifferentNovels(novel, incoming) &&
      matchesSavedChapterPattern(novel, incoming)
    );
  });
}

/**
 * The record a save of `source` (page metadata or the popup's form) would
 * produce, so a preview lookup and the save itself use exactly the same
 * values. `status` is left undefined when the caller has none, so saving an
 * already tracked novel keeps its status.
 */
export function buildSaveCandidate(source) {
  const chapterUrl = String(source.lastReadChapterUrl || "").trim();

  return {
    title: String(source.title || "").trim(),
    sourceSite: getHostname(chapterUrl),
    novelHomeUrl: String(source.novelHomeUrl || "").trim() || chapterUrl,
    lastReadChapterUrl: chapterUrl,
    lastReadChapterLabel: String(source.lastReadChapterLabel || "").trim(),
    coverImageUrl: String(source.coverImageUrl || "").trim(),
    status: source.status || undefined
  };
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
  const existing = findExistingNovelForSave(await getNovels(), candidate);
  if (existing) {
    candidate.novelHomeUrl = existing.novelHomeUrl || candidate.novelHomeUrl;
    candidate.coverImageUrl = existing.coverImageUrl || candidate.coverImageUrl;
  }
  return upsertNovel(candidate);
}

export function normalizeUrl(url) {
  if (!url) {
    return "";
  }

  try {
    const parsed = new URL(url);
    if (!new Set(["http:", "https:"]).has(parsed.protocol)) {
      return "";
    }
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return String(url).trim();
  }
}

export function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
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

async function saveNovels(novels) {
  // Compatibility bridge for callers that still provide the legacy array shape
  // (currently only importNovelsJson). Rebuilds the novel set from scratch but
  // keeps this state's identity - device id, clock, sync account, cursor - so
  // importing a backup does not disconnect the device from its linked sync
  // account or force every already-synced novel through a full resync.
  const previous = await getSyncState();
  let state = { ...previous, novels: {}, pendingMutations: [], appliedMutations: {} };
  // Field values and chapter reads are clocked differently:
  // - Fields (title, status, rating, notes…) get a fresh local clock, as any
  //   local edit does, so values restored from a backup and edits not yet
  //   synced are not overruled by older server values.
  // - Each chapter read is its own checkpoint carrying the clock of when it
  //   was read, as the legacy migration in getSyncState does. Queueing those
  //   through the local clock (enqueue) stamped every chapter with the import
  //   time: an HLC never moves backwards, so a restored library looked like a
  //   year of reading done in one afternoon. A read with no usable date falls
  //   back to the import time rather than 1970.
  const record = (novelId, type, clock, payload) => {
    const mutation = {
      mutationId: globalThis.crypto.randomUUID(),
      deviceId: state.deviceId,
      novelId,
      generation: 1,
      clock,
      type,
      payload
    };
    state = applyMutation(state, mutation);
    state.pendingMutations.push(mutation);
  };
  const localClock = () => tickClock(state.clock, state.deviceId);
  const readClock = (readAt) => {
    const wallMs = Date.parse(readAt || "");
    return Number.isFinite(wallMs) && wallMs > 0 ? { wallMs, logical: 0, actorId: state.deviceId } : localClock();
  };

  for (const novel of novels) {
    const novelId = novel.id || globalThis.crypto.randomUUID();
    const history = normalizeChapterHistory(novel.chapterHistory);
    const reads = history.length ? history : [{
      url: novel.lastReadChapterUrl,
      label: novel.lastReadChapterLabel,
      readAt: novel.updatedAt
    }];
    // No `event` in the create: its checkpoint would take the create's (fresh)
    // clock. The server still matches the novel by its URLs and title.
    record(novelId, "novel.create", localClock(), pickKnownFields(novel));
    for (const [index, read] of reads.entries()) {
      const event = toEvent(read, novelId, index, state.deviceId);
      if (!event.url) continue;
      record(novelId, "checkpoint.record", readClock(read.readAt), { event });
    }
    // A floor at the epoch evicts nothing but keeps the backup's earlier count.
    const earlier = Math.max(0, Math.floor(Number(novel.earlierChapterCount) || 0));
    const floor = nextHistoryFloor(state.novels[novelId]) || (earlier ? { at: { wallMs: 0, logical: 0, actorId: "" }, count: 0 } : null);
    if (floor) record(novelId, "novel.patch", localClock(), { [HISTORY_FLOOR_FIELD]: { ...floor, count: floor.count + earlier } });
  }
  await saveSyncState(state);
  notifyPendingSync();
}

function mergeChapterHistories(left, right) {
  return normalizeChapterHistory([...(left || []), ...(right || [])]);
}

export function matchesNovel(existing, incoming) {
  return sameSiteWork(existing, incoming) ?? matchesNovelIdentity(existing, incoming);
}



export async function upsertNovel(input) {
  let state = await getSyncState();
  const novels = materializeNovels(state);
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
  return materializeNovels(state).find((novel) => novel.id === novelId);
}

export async function autoUpdateNovelProgress(input) {
  let state = await getSyncState();
  const novels = materializeNovels(state);
  const existing = findTrackedNovelForAutoUpdate(novels, input);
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
    payload: novelFields({ ...input, novelHomeUrl: nextHomeUrl || currentHomeUrl }, existing, now)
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
  const updatedNovel = materializeNovels(state).find((novel) => novel.id === existing.id);
  return { updated: true, reason: "progress-updated", novel: updatedNovel };
}

export async function updateNovel(id, patch) {
  let state = await getSyncState();
  const novels = materializeNovels(state);
  const now = new Date().toISOString();
  const existing = novels.find((novel) => novel.id === id);
  const raw = rawNovel(state, id);
  if (!existing || !raw) return;
  state = enqueue(state, { novelId: id, generation: raw.generation, type: "novel.patch", payload: novelFields(patch, existing, now) });
  if (normalizeUrl(patch.lastReadChapterUrl) && normalizeUrl(patch.lastReadChapterUrl) !== normalizeUrl(existing.lastReadChapterUrl)) {
    const event = toEvent({ url: patch.lastReadChapterUrl, label: patch.lastReadChapterLabel, readAt: now }, id, Date.now(), state.deviceId);
    state = enqueueCheckpoint(state, id, event);
  }
  await saveSyncState(state);
  notifyPendingSync();
}

/** The novel a chapter URL belongs to: its current chapter or one in its history. */
export async function findNovelByChapterUrl(url) {
  const target = normalizeUrl(url);
  if (!target) return null;
  return (await getNovels()).find((novel) =>
    normalizeUrl(novel.lastReadChapterUrl) === target ||
    (novel.chapterHistory || []).some((entry) => normalizeUrl(entry.url) === target)) || null;
}

// Where in the current chapter the reader stopped: the top visible paragraph's
// index and text hash (which survive ads shifting the layout), and the scroll
// fraction as a last resort. Only the novel's current chapter has one.
function readingPositionFrom(input, url) {
  const fraction = Number(input?.fraction);
  const paragraph = Number(input?.paragraph);
  return {
    url,
    paragraph: Number.isInteger(paragraph) && paragraph >= 0 && paragraph < 100_000 ? paragraph : -1,
    hash: /^[0-9a-f]{1,16}$/.test(String(input?.hash || "")) ? String(input.hash) : "",
    fraction: Number.isFinite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 1000 : 0
  };
}

function novelReadingAt(state, url) {
  return url ? materializeNovels(state).find((novel) => normalizeUrl(novel.lastReadChapterUrl) === url) : null;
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

export async function exportNovelsJson() {
  const novels = await getNovels();
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      version: IMPORT_VERSION,
      novels
    },
    null,
    2
  );
}

export async function importNovelsJson(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("Import file is empty");
  }

  if (text.length > MAX_IMPORT_BYTES) {
    throw new Error("Import file is too large");
  }

  const parsed = JSON.parse(text);
  if (parsed?.version != null && parsed.version !== IMPORT_VERSION) {
    throw new Error("Unsupported backup version");
  }
  const incomingNovels = Array.isArray(parsed) ? parsed : parsed?.novels;
  if (!Array.isArray(incomingNovels)) {
    throw new Error("Invalid import format");
  }

  const existingNovels = await getNovels();
  let merged = [...existingNovels];

  for (const item of incomingNovels) {
    const input = {
      title: String(item.title || "").trim(),
      sourceSite: String(item.sourceSite || "").trim(),
      novelHomeUrl: item.novelHomeUrl || "",
      lastReadChapterUrl: item.lastReadChapterUrl || "",
      lastReadChapterLabel: item.lastReadChapterLabel || "",
      coverImageUrl: item.coverImageUrl || "",
      status: item.status || "active",
      tags: normalizeTags(item.tags),
      notes: normalizeNotes(item.notes),
      rating: normalizeRating(item.rating)
    };

    if (!hasRequiredNovelIdentity(input)) {
      continue;
    }

    const existing = findExistingNovelForSave(merged, input);
    if (!existing) {
      merged = [
        {
          id: item.id || globalThis.crypto.randomUUID(),
          title: input.title || "Untitled Novel",
          sourceSite: input.sourceSite || getHostname(input.lastReadChapterUrl) || "Unknown source",
          novelHomeUrl: normalizeUrl(input.novelHomeUrl),
          lastReadChapterUrl: normalizeUrl(input.lastReadChapterUrl),
          lastReadChapterLabel: String(input.lastReadChapterLabel || "").trim(),
          coverImageUrl: normalizeUrl(input.coverImageUrl),
          status: input.status,
          tags: input.tags,
          notes: input.notes,
          rating: input.rating,
          chapterHistory: normalizeChapterHistory(item.chapterHistory),
          earlierChapterCount: item.earlierChapterCount,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || new Date().toISOString()
        },
        ...merged
      ];
      continue;
    }

    merged = merged.map((novel) => {
      if (novel.id !== existing.id) {
        return novel;
      }

      return {
        ...novel,
        title: input.title || novel.title,
        sourceSite: input.sourceSite || novel.sourceSite,
        novelHomeUrl: normalizeUrl(input.novelHomeUrl || novel.novelHomeUrl),
        lastReadChapterUrl: normalizeUrl(input.lastReadChapterUrl || novel.lastReadChapterUrl),
        lastReadChapterLabel: String(input.lastReadChapterLabel || novel.lastReadChapterLabel).trim(),
        coverImageUrl: normalizeUrl(input.coverImageUrl || novel.coverImageUrl),
        status: input.status || novel.status,
        tags: item.tags != null ? input.tags : novel.tags,
        notes: item.notes != null ? input.notes : novel.notes,
        rating: item.rating != null ? input.rating : novel.rating,
        chapterHistory: mergeChapterHistories(novel.chapterHistory, item.chapterHistory),
        earlierChapterCount: Math.max(Number(novel.earlierChapterCount) || 0, Number(item.earlierChapterCount) || 0),
        updatedAt: item.updatedAt || novel.updatedAt
      };
    });
  }

  await saveNovels(merged);
  return merged.length;
}
