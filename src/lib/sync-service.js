import { assertCurrentAccount, getAccessToken, getAccountStatus, signOut } from "./auth.js";
import { READING_TIME_KEY, remapReadingTime } from "./reading-time.js";
import { platformFetch } from "./platform-http.js";
import { getStorageLocal } from "./extension-api.js";
import { disconnectSyncAccount, getSyncState, queueLibrary, markAccountSynced, mergeSyncResult, prepareSyncForAccount, saveSyncState } from "./storage.js";
import { activeRejections } from "./sync-reconcile.js";
import { SyncClient } from "./sync-client.js";
import { API_BASE_URL } from "./config.js";
import { getApiClientIdentity } from "./api-client-identity.js";
import { API_ROUTES, apiClientHeaders } from "./api-version.js";

export const SYNC_META_KEY = "novel-tracker:sync-meta";

export function createQueuedTask(task) {
  let activeTask = null;
  let rerunRequested = false;
  return function run() {
    if (activeTask) {
      rerunRequested = true;
      return activeTask;
    }
    activeTask = (async () => {
      do {
        rerunRequested = false;
        try {
          await task();
        } catch (error) {
          // A sign-in can queue a new run just as the old session aborts.
          // Only the last requested pass determines the shared result.
          if (!rerunRequested) throw error;
        }
      } while (rerunRequested);
    })().finally(() => {
      activeTask = null;
    });
    return activeTask;
  };
}

/**
 * Serializes distinct write tasks in submission order.
 *
 * Not the same shape as createQueuedTask above: that one collapses repeat runs
 * of a single idempotent job, which is right for "sync again" but wrong for
 * library mutations — collapsing them would silently drop writes.
 */
export function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const result = tail.then(task, task);
    // Keep the chain alive regardless of how the caller's task settled; the
    // caller still receives the original (possibly rejecting) promise.
    tail = result.then(() => {}, () => {});
    return result;
  };
}

// The one queue every read-modify-write of the library goes through: the
// background's message handlers and sync's own saves.
export const libraryWrites = createSerialQueue();
export const readingTimeWrites = createSerialQueue();

async function moveReadingTime(mappings) {
  const storage = getStorageLocal();
  if (!storage || !mappings?.some(({ localNovelId, canonicalNovelId }) => localNovelId !== canonicalNovelId)) return;
  await readingTimeWrites(async () => {
    const record = (await storage.get(READING_TIME_KEY))[READING_TIME_KEY];
    const next = remapReadingTime(record, mappings);
    if (next !== record) await storage.set({ [READING_TIME_KEY]: next });
  });
}

function storageArea() {
  const storage = getStorageLocal();
  if (!storage) throw new Error("Extension storage is unavailable");
  return storage;
}

async function writeMeta(patch) {
  const current = await getSyncStatus();
  const next = { ...current, ...patch };
  await storageArea().set({ [SYNC_META_KEY]: next });
  return next;
}

export async function getSyncStatus() {
  const result = await storageArea().get(SYNC_META_KEY);
  return result[SYNC_META_KEY] || {
    state: "local-only",
    lastSyncedAt: "",
    lastError: ""
  };
}

export async function syncLibrary(client, subject, guard = async () => {}) {
  // Network calls stay outside the queue. Decide whether to push only after
  // merging any local saves that landed during the (possibly paginated) pull.
  const commit = (base, result, mappings, save) => libraryWrites(async () => {
    const merged = await mergeSyncResult(base, result, mappings);
    await guard();
    const saved = await save(merged);
    await moveReadingTime(mappings);
    return saved || merged;
  });
  const initial = await libraryWrites(async () => {
    await guard();
    return prepareSyncForAccount(subject);
  });
  async function pull(base, confirming = false) {
    const pulled = await client.pull(base);
    const saved = await commit(base, pulled.state, [], (state) => {
      if (pulled.reset) queueLibrary(state, subject);
      return markAccountSynced(state);
    });
    if (confirming && pulled.reset) throw new Error("Cloud library changed. Please retry sync.");
    return saved;
  }
  const base = await pull(initial);
  if (!base.pendingMutations.length) return [];

  const pushed = await client.push(base);
  const saved = await commit(base, pushed.state, pushed.novelIdMappings, pushed.current ? markAccountSynced : saveSyncState);
  if (!pushed.current) await pull(saved, true);
  // Only the batch we sent can be missing acknowledgements. A later save
  // is already queued by the background writer and has never been sent.
  if (pushed.state.pendingMutations.length) throw new Error("Changes are still pending. Please retry sync.");
  return pushed.rejected || [];
}

export function createApiClient(account) {
  return new SyncClient({
    baseUrl: API_BASE_URL,
    getAccessToken: (options) => getAccessToken({ ...options, account }),
    clientIdentity: getApiClientIdentity(),
    fetchImpl: platformFetch
  });
}

async function synchronize() {
  const account = await getAccountStatus();
  if (!account.signedIn) {
    return writeMeta({ state: "local-only", lastError: "" });
  }
  await writeMeta({ state: "syncing", lastError: "" });
  try {
    const client = createApiClient(account);
    const guard = () => assertCurrentAccount(account);
    await syncLibrary(client, account.subject, guard);
    const state = await getSyncState();
    await guard();
    if (state.pendingMutations.length) {
      // Request the next pass without awaiting our own queued task.
      runQueuedSync();
      return;
    }
    const rejected = activeRejections(state);
    if (rejected.length) {
      const reasons = [...new Set(rejected.map((item) => item.reason))].join(", ");
      const remedy = rejected.some(({ reason }) => reason === "stale-generation")
        ? "Export JSON to review edits made before a restore."
        : "Edit and save the affected book to retry.";
      return writeMeta({
        state: "error",
        lastError: `${rejected.length} change${rejected.length === 1 ? "" : "s"} kept locally (${reasons}). ${remedy}`
      });
    }
    return writeMeta({ state: "synced", lastSyncedAt: new Date().toISOString(), lastError: "" });
  } catch (error) {
    await writeMeta({ state: "error", lastError: error?.message || "Synchronization failed" });
    throw error;
  }
}

const runQueuedSync = createQueuedTask(synchronize);

export function syncNow() {
  return runQueuedSync();
}

// Deletes the Novel Tracker account itself, not just its synced rows: the
// server drops the sync data, revokes the Sign in with Apple token when the
// account came from Apple, and removes the identity provider user. Required by
// App Store guideline 5.1.1(v) — offering only a "disconnect" is not enough.
// The library stored on this device is deliberately left alone.
export async function deleteAccount() {
  const account = await getAccountStatus();
  const token = await getAccessToken({ account });
  if (!token) throw new Error("Sign in is required to delete your account");
  const response = await platformFetch(`${API_BASE_URL}${API_ROUTES.deleteAccount}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, ...apiClientHeaders(getApiClientIdentity()) }
  });
  if (!response.ok) throw new Error(`Account deletion failed (${response.status})`);
  await libraryWrites(async () => {
    await assertCurrentAccount(account);
    await signOut(account);
    await disconnectSyncAccount();
  });
  return writeMeta({ state: "local-only", lastSyncedAt: "", lastError: "" });
}
