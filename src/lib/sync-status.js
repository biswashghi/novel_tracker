// Keep persisted values compatible with existing profiles and their UI.
export const SYNC_STATUS = Object.freeze({
  local: "local-only", busy: "syncing", failed: "error", saved: "synced"
});

export function syncStatus(state, detail = "") {
  switch (state) {
    case SYNC_STATUS.local:
    case SYNC_STATUS.busy:
      return { state, lastError: "" };
    case SYNC_STATUS.saved:
      return { state, lastSyncedAt: new Date().toISOString(), lastError: "" };
    case SYNC_STATUS.failed:
      return { state, lastError: detail || "Synchronization failed" };
    default:
      throw new Error("Unknown sync state");
  }
}

export function accountDisplay(account, sync, relative) {
  const title = account.signedIn ? account.name || account.email || "Novel Tracker account" : "On this device";
  const indicator = account.signedIn ? "" : "signed-out";
  if (account.sharedPending) return { title, indicator, detail: "Review account before syncing" };
  if (!account.signedIn) return { title, indicator, detail: "No account needed" };
  if (sync.state === SYNC_STATUS.busy) return { title, indicator: "syncing", detail: "Synchronizing…" };
  if (sync.state === SYNC_STATUS.failed) {
    return { title, indicator: "error", detail: sync.lastError ? "Sync paused · " + sync.lastError : "Sync paused" };
  }
  const detail = sync.lastSyncedAt ? "Synced " + relative(sync.lastSyncedAt) : "Ready to sync";
  return sync.lastError ? { title, indicator: "error", detail: detail + " · " + sync.lastError } : { title, indicator, detail };
}
