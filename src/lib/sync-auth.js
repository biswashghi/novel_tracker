import { API_BASE_URL } from "./config.js";
import { API_ROUTES, apiClientHeaders } from "./api-version.js";
import { syncSessionStore } from "./sync-session-store.js";
import { platformFetch } from "./platform-http.js";
import { decodeJwtPayload, needsRefresh, tokenDeadline, randomValue, sha256 } from "./session-policy.js";

// Sync has its own credential. Account deletion, the catalog and interactive
// sign-in keep their original issuer. Nothing in a response can select a URL.
export { SYNC_SESSION_KEY } from "./sync-session-store.js";
const platforms = new Set(["chrome", "firefox", "safari", "safari-ios-app"]);
const ISSUER = API_BASE_URL + "/better-auth";
const CLIENT = "novel-tracker-owner";
const REQUEST_TIMEOUT_MS = 8_000;
const OFFER = "x-novel-tracker-sync-auth";
const PROTOCOL = "owner-v1";
const CHALLENGE = "x-novel-tracker-challenge";
const TICKET = "x-novel-tracker-ticket";

class ExpiredSyncGrant extends Error {}

function requireMatch(ok) {
  if (!ok) throw new Error("Sync session could not be verified");
}

async function post(action, fields, identity) {
  const response = await platformFetch(ISSUER + "/extension/" + action, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { ...apiClientHeaders(identity), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT, ...fields }).toString()
  });
  if (action === "refresh" && response.status === 403) throw new ExpiredSyncGrant();
  requireMatch(response.ok);
  return response.json();
}

function matches(record, account) {
  return record?.issuer === ISSUER && record.sessionId === account.sessionId &&
    record.subject === account.subject && record.provider === account.provider;
}

function checkClaims(token, account) {
  // Consistency checks only. The sync server verifies signatures and ownership.
  const claims = decodeJwtPayload(token);
  requireMatch(claims.iss === ISSUER && claims.sub === account.subject && claims.client_id === CLIENT &&
    [claims.aud].flat().includes(API_BASE_URL) && claims.sid && claims.exp > Date.now() / 1000);
}

function candidate(tokens, account) {
  checkClaims(tokens.access_token, account);
  requireMatch(tokens.refresh_token && Number(tokens.expires_in) > 0 && tokens.provider === account.provider);
  return {
    issuer: ISSUER, sessionId: account.sessionId, subject: account.subject, provider: account.provider,
    accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: tokenDeadline(tokens.expires_in)
  };
}

function revoke(record, identity) {
  if (record?.issuer === ISSUER && record.refreshToken) {
    return post("end", { refresh_token: record.refreshToken }, identity).catch(() => {});
  }
}

export async function clearSyncSession(sessionId, identity) {
  if (!sessionId) return;
  const store = syncSessionStore(identity.platform, sessionId);
  const record = await store.read();
  if (record?.sessionId !== sessionId) return;
  await store.clear();
  await revoke(record, identity);
}

function clean(state, account) {
  const empty = state.cursor === "0" && !state.libraryId && state.novels && !Object.keys(state.novels).length;
  return state.syncAccountSubject === account.subject && (state.libraryId || empty) && state.cursor &&
    !state.pendingMutations.length && !state.rejectedChanges?.length;
}

// A single instance belongs to one serialized sync pass. No offer means no
// exchange request. Failed exchanges leave the existing login untouched.
export function syncAuthorization({ account, identity, legacy, guard, readState }) {
  const supported = platforms.has(identity.platform) && account.sessionId &&
    !account.needsAccountConfirmation && ["google", "apple"].includes(account.provider);
  if (!supported) return { getAccessToken: legacy, fetchImpl: platformFetch };

  // One mutually exclusive phase prevents re-enrollment after a fallback.
  const phase = { legacy: "legacy", invited: "invited", active: "active", fallback: "fallback" };
  let current = phase.legacy;
  const headers = apiClientHeaders(identity);
  const store = syncSessionStore(identity.platform, account.sessionId);

  async function rotate(record) {
    const tokens = await post("refresh", { refresh_token: record.refreshToken }, identity);
    requireMatch(tokens.refresh_token !== record.refreshToken);
    return candidate(tokens, account);
  }

  async function save(record) {
    await guard();
    await store.write(record);
    await guard();
  }

  async function getAccessToken(options) {
    await guard();
    if (options?.forceRefresh && current === phase.active) {
      // A deployment rollback can remove the second verifier. Retry the
      // rejected request once with Keycloak, without replaying network failures.
      current = phase.fallback;
      await clearSyncSession(account.sessionId, identity).catch(() => {});
      return legacy();
    }
    if (current === phase.fallback) return legacy(options);
    let record = await store.read().catch(() => undefined);
    if (!matches(record, account)) return legacy(options);
    try {
      if (needsRefresh(record)) {
        record = await rotate(record);
        await save(record);
      }
      checkClaims(record.accessToken, account);
    } catch (error) {
      // A definitive refusal lets the next clean legacy pass request a new
      // grant. Outages leave the stored refresh token available for retry.
      if (error instanceof ExpiredSyncGrant) {
        await guard();
        const latest = await store.read().catch(() => null);
        if (latest?.refreshToken === record.refreshToken) await store.clear().catch(() => {});
      }
      current = phase.fallback;
      return legacy(options);
    }
    await guard();
    current = phase.active;
    return record.accessToken;
  }

  async function fetchImpl(url, init) {
    const response = await platformFetch(url, { ...init, redirect: "error" });
    if (current === phase.legacy && response.ok && response.headers?.get?.(OFFER) === PROTOCOL) current = phase.invited;
    return response;
  }

  async function probe(token, state, extra = {}) {
    await guard();
    const response = await platformFetch(API_BASE_URL + API_ROUTES.pullSync + "?cursor=" + encodeURIComponent(state.cursor), {
      credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { ...headers, ...extra, authorization: "Bearer " + token }
    });
    requireMatch(response.ok);
    const result = await response.json();
    requireMatch((result.libraryId ?? "") === (state.libraryId ?? "") && result.cursor === state.cursor &&
      !result.snapshot && !result.hasMore && result.mutations?.length === 0);
    return response;
  }

  async function afterSync(state) {
    if (current !== phase.invited || !clean(state, account)) return;
    let pending;
    try {
      const verifier = randomValue();
      const challenge = await sha256(verifier);
      const response = await probe(await legacy(), state, { [CHALLENGE]: challenge });
      const ticket = response.headers.get(TICKET);
      requireMatch(ticket);
      const grant = await post("exchange", { ticket, code_verifier: verifier }, identity);
      pending = candidate(grant, account);
      pending = await rotate(pending);
      await probe(pending.accessToken, state);
      const now = await readState();
      requireMatch(clean(now, account) && now.libraryId === state.libraryId && now.cursor === state.cursor);
      await save(pending);
      const committed = await store.read();
      requireMatch(matches(committed, account) && committed.accessToken === pending.accessToken);
      pending = null;
      await probe(committed.accessToken, state, { [OFFER]: "committed" });
    } finally {
      await revoke(pending, identity);
    }
  }

  return { getAccessToken, fetchImpl, afterSync };
}
