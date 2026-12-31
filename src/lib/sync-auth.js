import { HANDOFF, SYNC_PLATFORMS, SYNC_PROVIDERS } from "./sync-protocol.js";
import { syncReadiness } from "./sync-reconcile.js";
import { needsRefresh } from "./session-policy.js";
import { syncSessionStore } from "./sync-session-store.js";
import { platformFetch } from "./platform-http.js";
import { ISSUER, ExpiredSyncGrant, checkClaims, revoke, syncTransport } from "./sync-transport.js";

export { SYNC_SESSION_KEY } from "./sync-session-store.js";

function matches(record, account) {
  return record?.issuer === ISSUER && record.sessionId === account.sessionId &&
    record.subject === account.subject && record.provider === account.provider;
}

export async function clearSyncSession(sessionId, identity) {
  if (!sessionId) return;
  const store = syncSessionStore(sessionId);
  const record = await store.read();
  if (record?.sessionId !== sessionId) return;
  if (await store.discard(record)) await revoke(record, identity);
}

function clean(state, account) {
  const empty = state.cursor === "0" && !state.libraryId && state.novels && !Object.keys(state.novels).length;
  return state.syncAccountSubject === account.subject && (state.libraryId || empty) && state.cursor &&
    syncReadiness(state).ready;
}

// State belongs to one serialized sync pass. Only a proven absence accepts
// an offer. Fallback disables both rotation and enrollment for this pass.
export function syncAuthorization({ account, identity, legacy, guard, readState,
  store = syncSessionStore(account.sessionId), transport = syncTransport(account, identity, guard) }) {
  if (account.directLogin || !SYNC_PLATFORMS.includes(identity.platform) || !account.sessionId ||
      account.needsAccountConfirmation || !SYNC_PROVIDERS.includes(account.provider)) {
    return { getAccessToken: legacy, fetchImpl: platformFetch };
  }
  let phase = "initial";

  async function fallback(options) {
    phase = "fallback";
    await guard();
    return legacy(options);
  }

  async function getAccessToken(options) {
    await guard();
    if (phase === "fallback") return legacy(options);
    if (phase === "active" && options?.forceRefresh) return fallback();
    let record, rotated;
    try {
      record = await store.read();
      if (!record) {
        if (phase === "initial") phase = "legacy";
        return legacy(options);
      }
      if (!matches(record, account)) return fallback(options);
      if (record.provisional) {
        if (await store.discard(record)) void revoke(record, identity);
        return fallback(options);
      }
      if (needsRefresh(record)) {
        rotated = await transport.rotate(record);
        record = await store.replace(record, rotated, guard);
        rotated = null;
      }
      checkClaims(record.accessToken, account);
    } catch (error) {
      if (rotated) void revoke(rotated, identity);
      if (error instanceof ExpiredSyncGrant) await store.discard(record).catch(() => {});
      return fallback(options);
    }
    await guard();
    phase = "active";
    return record.accessToken;
  }

  async function fetchImpl(url, init) {
    const response = await platformFetch(url, { ...init, redirect: "error" });
    if (phase === "legacy" && response.ok && response.headers?.get?.(HANDOFF.offer) === HANDOFF.protocol) phase = "invited";
    return response;
  }

  async function afterSync(state) {
    if (phase !== "invited" || !clean(state, account)) return;
    phase = "fallback";
    let pending;
    try {
      pending = await transport.exchange(legacy, state);
      pending = await transport.rotate(pending);
      await transport.probe(pending.accessToken, state);
      const validate = async () => {
        await guard();
        const now = await readState();
        if (!clean(now, account) || now.libraryId !== state.libraryId || now.cursor !== state.cursor) {
          throw Error("Library changed during enrollment");
        }
      };
      const active = await store.replace(undefined, pending, validate);
      pending = null;
      phase = "active";
      // Best effort, once. Only local readback determines adoption.
      await transport.probe(active.accessToken, state, { [HANDOFF.offer]: HANDOFF.committed })
        .catch(() => console.info("Sync confirmation unavailable"));
    } finally {
      await revoke(pending, identity);
    }
  }

  return { getAccessToken, fetchImpl, afterSync };
}
