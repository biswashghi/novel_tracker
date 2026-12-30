import { getExtensionApi, getStorageLocal, containingAppPlatform } from "./extension-api.js";
import { applyMutationInPlace, createSyncState, pickKnownFields, purgeExpiredTombstonesInPlace, setById } from "./sync-core.js";
import { normalizeUrl } from "./novel-matching.js";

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

// Only the object returned by a read can use its baseline for a partial save.
const baselines = new WeakMap();
const touched = new WeakMap();

export function unchangedNovels(state) {
  touched.set(state.novels, new Set());
}

export function useBaseline(target, current) {
  baselines.set(target.novels, baselines.get(current.novels) || new Map());
  return target;
}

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
  // Safari storage can reuse one array for multiple empty lists. Local edits
  // append in place, so the pending queue must own its array.
  if (!index.pendingMutations?.length) index.pendingMutations = [];
  else if (index.rejectedChanges?.length) {
    // Older writes could persist the same raw mutation in both lists.
    // Only remove a duplicate backed by pending work, never a rejection.
    const pending = new Set(index.pendingMutations.map((item) => item.mutationId));
    index.rejectedChanges = index.rejectedChanges.filter((entry) =>
      entry.mutation || !entry.mutationId || !pending.has(entry.mutationId));
  }
  const stored = novelIds.length ? await storage.get(novelIds.map(novelKey)) : {};
  const novels = {};
  const baseline = new Map();
  for (const id of novelIds) {
    const novel = stored[novelKey(id)];
    // A reader can land between the writer's set and its removal of a novel.
    if (!novel) continue;
    setById(novels, id, novel);
    baseline.set(id, novel);
  }
  baselines.set(novels, baseline);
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

  const runtime = getExtensionApi()?.runtime;
  if (typeof document !== "undefined" && !containingAppPlatform() && runtime?.sendMessage &&
      /\/(popup|options)\.html$/.test(globalThis.location?.pathname || "")) {
    const result = await runtime.sendMessage({ type: "novel-tracker:library-bootstrap" });
    if (result?.error) throw new Error(result.error);
    const ready = (await storage.get(LIBRARY_INDEX_KEY))[LIBRARY_INDEX_KEY];
    if (!ready?.version) throw new Error("Library initialization failed");
    return withoutExpiredTombstones(await readLibrary(storage, ready));
  }

  const result = await storage.get([SYNC_STORAGE_KEY, STORAGE_KEY]);
  // Concurrent first reads share a single publication. Recheck after the
  // legacy read as another reader may already have finished migrating.
  initialization ||= initialize(storage, result).finally(() => { initialization = null; });
  await initialization;
  const ready = (await storage.get(LIBRARY_INDEX_KEY))[LIBRARY_INDEX_KEY];
  return withoutExpiredTombstones(await readLibrary(storage, ready));
}

let initialization;

export async function libraryOwnership() {
  const storage = getStorageArea();
  const index = (await storage.get(LIBRARY_INDEX_KEY))[LIBRARY_INDEX_KEY];
  if (index) return {
    subject: index.syncAccountSubject,
    hasData: Boolean(index.novelIds?.length || index.pendingMutations?.length || index.rejectedChanges?.length)
  };
  const legacy = await storage.get([SYNC_STORAGE_KEY, STORAGE_KEY]);
  const state = legacy[SYNC_STORAGE_KEY];
  return {
    subject: state?.syncAccountSubject,
    hasData: Boolean(legacy[STORAGE_KEY]?.length || Object.keys(state?.novels || {}).length || state?.pendingMutations?.length)
  };
}

async function initialize(storage, result) {
  if ((await storage.get(LIBRARY_INDEX_KEY))[LIBRARY_INDEX_KEY]?.version) return;
  const migrated = async (state) => {
    baselines.set(state.novels, new Map());
    await saveSyncState(state);
    if (result[SYNC_STORAGE_KEY] || result[STORAGE_KEY]) await storage.remove?.([SYNC_STORAGE_KEY, STORAGE_KEY]);
    return state;
  };
  if (result[SYNC_STORAGE_KEY]?.version) {
    return withoutExpiredTombstones(await migrated(result[SYNC_STORAGE_KEY]));
  }

  const state = createSyncState();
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
  return stored === novel || JSON.stringify(stored) !== JSON.stringify(novel);
}

export async function saveSyncState(state) {
  const storage = getStorageArea();
  const { novels = {}, ...index } = state;
  const baseline = baselines.get(novels) || new Map(
    ((await storage.get(LIBRARY_INDEX_KEY))[LIBRARY_INDEX_KEY]?.novelIds || []).map((id) => [id, null])
  );
  const changedIds = touched.get(novels);
  const ids = Object.keys(novels);
  const changes = { [LIBRARY_INDEX_KEY]: { ...index, novelIds: ids } };
  for (const id of ids) {
    if (hasChanged(baseline, id, novels[id], changedIds)) changes[novelKey(id)] = novels[id];
  }
  const removed = [...baseline.keys()].filter((id) => !Object.hasOwn(novels, id)).map(novelKey);
  // Index and changed novels in one set, so the writer never reads a mix.
  await storage.set(changes);
  baselines.set(novels, new Map(Object.entries(novels)));
  touched.delete(novels);
  if (removed.length) await storage.remove?.(removed);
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
      ...(Number.isSafeInteger(entry.readOrder) && entry.readOrder > 0 && entry.readOrder < history.length ? { readOrder: entry.readOrder } : {}),
      url,
      label: String(entry?.label || "").trim(),
      source: ["auto", "manual", "share"].includes(entry.source) ? entry.source : "manual",
      readAt: String(entry?.readAt || "").trim() || new Date().toISOString()
    });
  }

  return [...seen.values()];
}
