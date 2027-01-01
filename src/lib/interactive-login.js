import { getApiClientIdentity } from "./api-client-identity.js";
import { AUTH_API_ROUTES } from "./api-version.js";
import { API_BASE_URL } from "./config.js";
import { SYNC_PLATFORMS, HANDOFF, SYNC_PROVIDERS } from "./sync-protocol.js";
import { randomValue, sha256, decodeJwtPayload } from "./session-policy.js";
import { ISSUER, postCredential, checkClaims, ExpiredSyncGrant } from "./sync-transport.js";

export function isBetterSession(session) {
  return decodeJwtPayload(session?.accessToken).iss === ISSUER;
}

function validate(tokens, provider, subject) {
  if (!subject || !tokens.refresh_token || tokens.provider !== provider || !(tokens.expires_in > 0)) {
    throw Error("Sign-in could not be verified");
  }
  checkClaims(tokens.access_token, { subject });
  return tokens;
}

// The hint can select the provider flow on a returning device. Only the
// verified provider identity at the issuer decides which account signs in.
export async function interactiveLogin(platform, provider, redirect, lastSubject) {
  const identity = getApiClientIdentity();
  if (!SYNC_PROVIDERS.includes(provider) || identity.version === "unknown") return;
  const hint = lastSubject ? await sha256(lastSubject) : await platform.loginHint?.();
  // A clean browser can discover directory login without a remembered user.
  // The owner pilot and all unsupported surfaces still decline at the issuer.
  if (!SYNC_PLATFORMS.includes(identity.platform)) return;
  const verifier = randomValue(HANDOFF.verifierBytes);
  const state = randomValue(HANDOFF.verifierBytes);
  const start = await postCredential(HANDOFF.loginStart, {
    hint: hint || "", provider, redirect_uri: redirect, state, code_challenge: await sha256(verifier)
  }, identity).catch(() => null);
  if (!start?.request) return;
  const url = new URL(API_BASE_URL + AUTH_API_ROUTES.authorize);
  url.searchParams.set("request", start.request);
  // Firefox selects its loopback callback from the launch URL. The encrypted
  // request alone is opaque to browser.identity.launchWebAuthFlow.
  if (identity.platform === "firefox") url.searchParams.set("redirect_uri", redirect);
  const callback = new URL(await platform.authorize(url.href));
  const params = callback.searchParams;
  if (callback.href.split("?")[0] !== redirect || params.get("state") !== state) {
    throw Error("Sign-in state validation failed");
  }
  if (params.get("error") === "use_keycloak") return;
  if (params.has("error") || !params.get("code")) throw Error("Sign-in cancelled");
  const grant = await postCredential(HANDOFF.login, { code: params.get("code"), code_verifier: verifier }, identity);
  return validate(grant, provider, decodeJwtPayload(grant.access_token).sub);
}

export async function refreshLogin(session) {
  try {
    const tokens = await postCredential("refresh", { refresh_token: session.refreshToken }, getApiClientIdentity());
    if (tokens.refresh_token === session.refreshToken) throw Error("Login did not rotate");
    return validate(tokens, session.provider, session.subject);
  } catch (error) {
    if (error instanceof ExpiredSyncGrant) error.refused = true;
    throw error;
  }
}
