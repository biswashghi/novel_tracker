import { syncAuthorization } from "./sync-auth.js";
import { SYNC_STATUS, syncStatus } from "./sync-status.js";
import { createSerialQueue } from "./serial-queue.js";
import { endServerSession, assertCurrentAccount, getAccessToken, getAccountStatus, signOut } from "./auth.js";
import { READING_TIME_KEY, remapReadingTime } from "./reading-time.js";
import { platformFetch } from "./platform-http.js";
import { getStorageLocal, requireStorageLocal } from "./extension-api.js";
import { disconnectSyncAccount, getSyncState, queueLibrary, markAccountSynced, mergeSyncResult, prepareSyncForAccount, saveSyncState } from "./storage.js";
import { syncReadiness } from "./sync-reconcile.js";
import { SyncClient } from "./sync-client.js";
import { API_BASE_URL } from "./config.js";
import { getApiClientIdentity } from "./api-client-identity.js";
import { API_ROUTES, apiClientHeaders } from "./api-version.js";

export const SYNC_META_KEY = "novel-tracker:sync-meta";

export function createQueuedTask(task) {
  let activeTask = null;
  let rerunRequested = false;
  async function drain() {
    try {
      for (;;) {
        try {
          await task();
        } catch (error) {
          // A sign-in can queue a new run just as the old session aborts.
          // Only the last requested pass determines the shared result.
          if (!rerunRequested) throw error;
        }
        if (!rerunRequested) return;
        rerunRequested = false;
      }
    } finally {
      // Clear in the same turn as the final decision. A separate promise
      // reaction leaves a gap where callers can join an already finished run.
      activeTask = null;
    }
  }
  return function run() {
    if (activeTask) rerunRequested = true;
    else activeTask = Promise.resolve().then(drain);
    return activeTask;
  };
}

export { createSerialQueue };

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

async function writeMeta(patch) {
  const current = await getSyncStatus();
  const next = { ...current, ...patch };
  await requireStorageLocal().set({ [SYNC_META_KEY]: next });
  return next;
}

export async function getSyncStatus() {
  const result = await requireStorageLocal().get(SYNC_META_KEY);
  return result[SYNC_META_KEY] || { ...syncStatus(SYNC_STATUS.local), lastSyncedAt: "" };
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
    return writeMeta(syncStatus(SYNC_STATUS.local));
  }
  await writeMeta(syncStatus(SYNC_STATUS.busy));
  try {
    const guard = () => assertCurrentAccount(account);
    const identity = getApiClientIdentity();
    const auth = syncAuthorization({
      account, identity, guard, readState: getSyncState,
      legacy: (options) => getAccessToken({ ...options, account })
    });
    const client = new SyncClient({ baseUrl: API_BASE_URL, clientIdentity: identity, ...auth });
    await syncLibrary(client, account.subject, guard);
    const state = await getSyncState();
    await guard();
    const { pending, rejected } = syncReadiness(state);
    if (pending) {
      // Request the next pass without awaiting our own queued task.
      runQueuedSync();
      return;
    }
    if (rejected.length) {
      const reasons = [...new Set(rejected.map((item) => item.reason))].join(", ");
      const remedy = rejected.some(({ reason }) => reason === "stale-generation")
        ? "Export JSON to review edits made before a restore."
        : "Edit and save the affected book to retry.";
      return writeMeta(syncStatus(SYNC_STATUS.failed,
        `${rejected.length} change${rejected.length === 1 ? "" : "s"} kept locally (${reasons}). ${remedy}`));
    }
    // Migration is optional. It cannot turn a completed library sync into an error.
    const previous = await auth.afterSync?.(state).catch(() => console.warn("Optional sync session adoption deferred"));
    if (previous) void endServerSession(previous);
    await guard();
    return writeMeta(syncStatus(SYNC_STATUS.saved));
  } catch (error) {
    await writeMeta(syncStatus(SYNC_STATUS.failed, error?.message));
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
  if (response.status === 409 && account.provider === "apple" &&
      (await response.json()).error === "apple_reauthentication_required") {
    throw new Error("Sign out and sign back in with Apple before deleting this account. Your library is unchanged.");
  }
  if (!response.ok) throw new Error(`Account deletion failed (${response.status})`);
  await libraryWrites(async () => {
    await assertCurrentAccount(account);
    await signOut(account);
    await disconnectSyncAccount();
  });
  return writeMeta({ ...syncStatus(SYNC_STATUS.local), lastSyncedAt: "" });
}
