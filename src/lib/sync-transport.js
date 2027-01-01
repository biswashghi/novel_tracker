import { API_BASE_URL } from "./config.js";
import { API_ROUTES, AUTH_API_ROUTES, AUTH_API_VERSION_NUMBER, apiClientHeaders } from "./api-version.js";
import { HANDOFF } from "./sync-protocol.js";
import { platformFetch } from "./platform-http.js";
import { decodeJwtPayload, tokenDeadline, randomValue, sha256 } from "./session-policy.js";

export const ISSUER = API_BASE_URL + HANDOFF.path;
const CLIENT = HANDOFF.client;
const deadline = () => ({ timeoutMs: HANDOFF.requestMs, signal: AbortSignal.timeout(HANDOFF.requestMs) });

export class ExpiredSyncGrant extends Error {}

function requireMatch(ok) {
  if (!ok) throw new Error("Sync session could not be verified");
}

export async function postCredential(action, fields, identity, send = platformFetch) {
  const response = await send(API_BASE_URL + AUTH_API_ROUTES[action], {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    ...deadline(),
    headers: { ...apiClientHeaders(identity, AUTH_API_VERSION_NUMBER), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT, ...fields }).toString()
  });
  if (action === "refresh" && response.status === 403 &&
      (await response.json()).error === HANDOFF.expired) throw new ExpiredSyncGrant();
  requireMatch(response.ok);
  return response.json();
}

export function checkClaims(token, account) {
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

export function revoke(record, identity) {
  if (record?.issuer === ISSUER && record.refreshToken) {
    return postCredential("end", { refresh_token: record.refreshToken }, identity).catch(() => {});
  }
}

export function syncTransport(account, identity, guard, send = platformFetch) {
  const headers = apiClientHeaders(identity);
  async function rotate(record) {
    const tokens = await postCredential("refresh", { refresh_token: record.refreshToken }, identity, send);
    requireMatch(tokens.refresh_token !== record.refreshToken);
    return candidate(tokens, account);
  }

  async function probe(token, state, extra = {}) {
    await guard();
    const response = await send(API_BASE_URL + API_ROUTES.pullSync + "?cursor=" + encodeURIComponent(state.cursor), {
      credentials: "omit", redirect: "error", cache: "no-store", ...deadline(),
      headers: { ...headers, ...extra, authorization: "Bearer " + token }
    });
    requireMatch(response.ok);
    const result = await response.json();
    requireMatch((result.libraryId ?? "") === (state.libraryId ?? "") && result.cursor === state.cursor &&
      !result.snapshot && !result.hasMore && result.mutations?.length === 0);
    return response;
  }

  async function exchange(legacy, state) {
    const verifier = randomValue(HANDOFF.verifierBytes);
    const challenge = await sha256(verifier);
    const response = await probe(await legacy(), state, { [HANDOFF.challenge]: challenge });
    const ticket = response.headers.get(HANDOFF.ticket);
    requireMatch(ticket);
    const grant = await postCredential("exchange", { ticket, code_verifier: verifier }, identity, send);
    return candidate(grant, account);
  }

  return { exchange, rotate, probe };
}
