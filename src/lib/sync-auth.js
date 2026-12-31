import { HANDOFF, SYNC_PLATFORMS, SYNC_PROVIDERS } from "./sync-protocol.js";
import { syncReadiness } from "./sync-reconcile.js";
import { needsRefresh } from "./session-policy.js";
import { LegacyRefreshRequired, syncSessionStore } from "./sync-session-store.js";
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
  let primaryOffered = false;
  let used;

  async function fallback(options) {
    phase = "fallback";
    await guard();
    return legacy(options);
  }

  async function readSession() {
    try {
      return await store.read();
    } catch (error) {
      if (!(error instanceof LegacyRefreshRequired) || phase !== "initial") throw error;
      // Refresh outside the storage queue. The existing refresh path checks
      // ownership and writes the shared primary only if it is still absent.
      await guard();
      await legacy({ forceRefresh: true });
      await guard();
      return store.read();
    }
  }

  async function getAccessToken(options) {
    await guard();
    if (phase === "fallback") return legacy(options);
    if (phase === "active" && options?.forceRefresh) return fallback();
    let record, rotated;
    try {
      record = await readSession();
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
    used = record;
    return record.accessToken;
  }

  async function fetchImpl(url, init) {
    const response = await platformFetch(url, { ...init, redirect: "error" });
    if (phase === "legacy" && response.ok && response.headers?.get?.(HANDOFF.offer) === HANDOFF.protocol) phase = "invited";
    if (phase === "active" && response.ok && response.headers?.get?.(HANDOFF.offer) === HANDOFF.primary) {
      primaryOffered = true;
    }
    return response;
  }

  async function afterSync(state) {
    if (!clean(state, account)) return;
    const validate = async () => {
      await guard();
      const now = await readState();
      if (!clean(now, account) || now.libraryId !== state.libraryId || now.cursor !== state.cursor) {
        throw Error("Library changed during enrollment");
      }
    };
    // Existing secondary grants (including Chrome 1.8.2) must pass a fresh
    // rotation and an unchanged cursor probe before changing the primary.
    if (phase === "active" && primaryOffered && used) {
      await validate();
      const rotated = await transport.rotate(used);
      let active;
      try {
        active = await store.replace(used, rotated, validate);
      } catch (error) {
        await revoke(rotated, identity);
        throw error;
      }
      const confirmation = await transport.probe(active.accessToken, state);
      return promote(active, confirmation, validate);
    }
    if (phase !== "invited") return;
    phase = "fallback";
    let pending;
    try {
      pending = await transport.exchange(legacy, state);
      pending = await transport.rotate(pending);
      await transport.probe(pending.accessToken, state);
      const active = await store.replace(undefined, pending, validate);
      pending = null;
      phase = "active";
      // Best effort, once. Only local readback determines adoption.
      const confirmation = await transport.probe(active.accessToken, state, { [HANDOFF.offer]: HANDOFF.committed })
        .catch(() => console.info("Sync confirmation unavailable"));
      return promote(active, confirmation, validate);
    } finally {
      await revoke(pending, identity);
    }
  }

  async function promote(active, response, validate) {
    if (response?.headers?.get(HANDOFF.offer) !== HANDOFF.primary) return;
    await guard();
    checkClaims(active.accessToken, account);
    return store.promote(active, validate);
  }

  return { getAccessToken, fetchImpl, afterSync };
}
