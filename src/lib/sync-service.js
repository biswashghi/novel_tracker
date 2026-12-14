import { getAccessToken, getAccountStatus, signOut } from "./auth.js";
import { platformFetch } from "./platform-http.js";
import { getStorageLocal } from "./extension-api.js";
import { disconnectSyncAccount, markAccountSynced, mergeSyncResult, prepareSyncForAccount, saveSyncState } from "./storage.js";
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
        await task();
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

export async function syncLibrary(client, subject) {
  // Network calls stay outside the queue. Decide whether to push only after
  // merging any local saves that landed during the (possibly paginated) pull.
  const commit = (base, result, mappings, save) => libraryWrites(async () => {
    const merged = await mergeSyncResult(base, result, mappings);
    return (await save(merged)) || merged;
  });
  const initial = await libraryWrites(() => prepareSyncForAccount(subject));
  const pulled = await client.pull(initial);
  const base = await commit(initial, pulled.state, [], state =>
    state.pendingMutations.length ? saveSyncState(state) : markAccountSynced(state)
  );
  if (!base.pendingMutations.length) return [];

  const pushed = await client.push(base);
  if (pushed.current) {
    await commit(base, pushed.state, pushed.novelIdMappings, markAccountSynced);
    return pushed.rejected;
  }
  const saved = await commit(base, pushed.state, pushed.novelIdMappings, saveSyncState);
  await commit(saved, (await client.pull(saved)).state, [], markAccountSynced);
  return pushed.rejected || [];
}

export function createApiClient() {
  return new SyncClient({
    baseUrl: API_BASE_URL,
    getAccessToken,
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
    const client = createApiClient();
    const rejected = await syncLibrary(client, account.subject);
    if (rejected.length) {
      const reasons = [...new Set(rejected.map((item) => item.reason))].join(", ");
      return writeMeta({
        state: "synced",
        lastSyncedAt: new Date().toISOString(),
        lastError: `${rejected.length} change${rejected.length === 1 ? "" : "s"} rejected (${reasons})`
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
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in is required to delete your account");
  const response = await platformFetch(`${API_BASE_URL}${API_ROUTES.deleteAccount}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, ...apiClientHeaders(getApiClientIdentity()) }
  });
  if (!response.ok) throw new Error(`Account deletion failed (${response.status})`);
  await signOut();
  await libraryWrites(() => disconnectSyncAccount());
  return writeMeta({ state: "local-only", lastSyncedAt: "", lastError: "" });
}
