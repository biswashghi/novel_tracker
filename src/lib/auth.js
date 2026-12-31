import { getApiClientIdentity } from "./api-client-identity.js";
import { activate, rememberSession, decodeJwtPayload, randomValue, sha256, tokenDeadline, needsRefresh, secondsRemaining } from "./session-policy.js";
import { isBetterSession, interactiveLogin, refreshLogin } from "./interactive-login.js";
import { ISSUER, revoke } from "./sync-transport.js";
import { clearSyncSession } from "./sync-auth.js";
import { primaryWrite } from "./sync-session-store.js";
import { createSerialQueue } from "./serial-queue.js";
import { libraryOwnership } from "./library-store.js";
import { containingAppPlatform, getExtensionApi, requireStorageLocal } from "./extension-api.js";
import { getAuthPlatform } from "./auth-platform.js";
import { platformFetch } from "./platform-http.js";
import { AUTH_PROVIDERS, AUTH_ISSUER } from "./config.js";
import { AUTH_STORAGE_KEY, HANDOFF } from "./sync-protocol.js";
export { AUTH_STORAGE_KEY };
export const AUTH_CONFIG = Object.freeze({
  issuer: AUTH_ISSUER,
  clientId: "novel-tracker-extension",
  scopes: "openid profile email offline_access"
});

// Google and Apple are deliberately separate accounts even for the same person
// and the same email address, so every token record carries the provider that
// minted it. The UI uses it to tell readers which library they're looking at,
// and the delete flow uses it to decide whether Apple's token also has to be
// revoked (Apple requires that on account deletion).
function resolveProvider(providerId) {
  if (!providerId) return AUTH_PROVIDERS[0];
  const provider = AUTH_PROVIDERS.find((candidate) => candidate.id === providerId);
  if (!provider) throw new Error(`Unknown sign-in provider: ${providerId}`);
  return provider;
}

async function readAuth() {
  const result = await requireStorageLocal().get(AUTH_STORAGE_KEY);
  return result[AUTH_STORAGE_KEY] || { active: null, pending: null, lastSubject: "", lastEmail: "", lastProvider: "" };
}

async function writeAuth(auth, saveShared) {
  // A delayed refresh or login must never restore a signed-out or replaced
  // primary. Session IDs stay stable across refresh, write revisions do not.
  return primaryWrite(async () => {
    const storage = requireStorageLocal();
    const stored = (await storage.get(AUTH_STORAGE_KEY))[AUTH_STORAGE_KEY];
    if (stored?.revision !== auth.revision) throw Error("Account changed during authentication");
    // Commit a new Safari login to the authoritative Keychain first. A
    // competing app sign-in must not leave this profile locally authorized.
    if (saveShared) await saveShared();
    auth.revision = crypto.randomUUID();
    await storage.set({ [AUTH_STORAGE_KEY]: auth });
    return auth;
  });
}

function publicAccount(auth) {
  const token = auth.active;
  return {
    signedIn: Boolean(token?.accessToken),
    ...(isBetterSession(token) ? { directLogin: true } : {}),
    sessionId: auth.sessionId || "",
    pendingId: auth.pending ? auth.pendingId || "" : "",
    sharedPending: Boolean(auth.pending?.fromApp),
    subject: token?.subject || "",
    email: token?.email || "",
    name: token?.name || token?.email || "",
    provider: token?.provider || "",
    expiresAt: Number(token?.expiresAt || 0),
    lastSubject: auth.lastSubject || "",
    lastEmail: auth.lastEmail || "",
    lastProvider: auth.lastProvider || "",
    needsAccountConfirmation: Boolean(auth.pending),
    pendingEmail: auth.pending?.email || "",
    pendingProvider: auth.pending?.provider || ""
  };
}

export function oauthRedirectUri(generatedUrl) {
  const redirect = new URL(generatedUrl);
  if (redirect.hostname.endsWith(".extensions.allizom.org")) {
    const extensionSubdomain = redirect.hostname.slice(0, -".extensions.allizom.org".length);
    if (!extensionSubdomain || extensionSubdomain.includes(".")) {
      throw new Error("Firefox returned an invalid extension callback URL");
    }
    return `http://127.0.0.1/mozoauth2/${extensionSubdomain}`;
  }
  return redirect.toString();
}

async function exchangeToken(parameters) {
  const url = `${AUTH_CONFIG.issuer}/protocol/openid-connect/token`;
  const formBody = new URLSearchParams(parameters).toString();
  const response = await platformFetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: formBody
  });
  if (!response.ok) {
    const detail = await response.text();
    const error = new Error(`Sign-in token exchange failed (${response.status}): ${detail.slice(0, 160)}`);
    error.refused = response.status === 400 || response.status === 401;
    throw error;
  }
  return response.json();
}

function tokenRecord(tokens, previous = {}, requestedProvider = "") {
  const claims = decodeJwtPayload(tokens.id_token || tokens.access_token);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || previous.refreshToken || "",
    idToken: tokens.id_token || previous.idToken || "",
    expiresAt: tokenDeadline(tokens.expires_in),
    subject: String(claims.sub || previous.subject || ""),
    email: String(claims.email || previous.email || ""),
    name: String(claims.name || claims.preferred_username || previous.name || ""),
    // `provider` is a Keycloak protocol mapper over the `identity_provider`
    // session note (see scripts/configure-keycloak.sh). Falling back to the
    // requested id keeps this correct against realms without that mapper,
    // such as the local/e2e stack.
    provider: String(claims.provider || previous.provider || requestedProvider || "")
  };
}

/**
 * Ends the identity provider's session for a refresh token we are letting
 * go of. Best effort: the local sign-out has already happened either way.
 */
export function endServerSession(session) {
  if (isBetterSession(session)) return revoke({ ...session, issuer: ISSUER }, getApiClientIdentity());
  const refreshToken = session?.refreshToken;
  if (!refreshToken) return;
  return platformFetch(`${AUTH_CONFIG.issuer}/protocol/openid-connect/logout`, {
    method: "POST", timeoutMs: HANDOFF.requestMs, signal: AbortSignal.timeout(HANDOFF.requestMs),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    // A string, not URLSearchParams: Safari's native HTTP bridge forwards
    // only string bodies, so the object used to arrive empty and the
    // server never ended the session.
    body: new URLSearchParams({ client_id: AUTH_CONFIG.clientId, refresh_token: refreshToken }).toString()
  }).catch(() => {});
}

/**
 * On iOS the app is the only place to sign in or out (Safari there can't run
 * an OAuth flow from the extension), so the session it keeps in the shared
 * keychain is authoritative. On macOS the extension signs itself in and the
 * keychain copy is a side effect, so an empty keychain there proves nothing.
 */
async function appOwnsSession(platform) {
  if (platform.kind !== "safari-native") return false;
  if (containingAppPlatform()) return true;
  try {
    return (await getExtensionApi()?.runtime?.getPlatformInfo?.())?.os === "ios";
  } catch {
    return false;
  }
}

// The library view and its first sync can both adopt the same Keychain login.
// Read inside the queue so each caller sees the session ID written by the last
// one, while still checking for account changes on every request.
const sessionReads = createSerialQueue();

function readCurrentAuth(platform = getAuthPlatform()) {
  if (platform.kind !== "safari-native") return readAuth();
  return sessionReads(async () => syncSafariSession(await readAuth(), platform));
}

/**
 * On Safari the containing app and the extension share one session through
 * the keychain. The extension keeps its own copy so it can sync while the
 * app isn't running, and on iOS that copy used to outlive the app's: signing
 * out (or deleting the account) in the app left the extension signed in and
 * syncing, while the app said "Cloud sync is off". Adopt the shared session
 * when the extension has none, and on iOS drop ours when the app's is gone
 * or belongs to another account.
 */
async function syncSafariSession(auth, platform) {
  // A pre-upgrade extension may already have adopted the app account
  // without linking its local library. Verify that record before using it.
  if (auth.active && !auth.sessionId) {
    const library = await libraryOwnership();
    if (library.hasData && library.subject !== auth.active.subject && (library.subject || !containingAppPlatform())) {
      auth.active = null;
    } else {
      auth.sessionId = globalThis.crypto.randomUUID();
    }
    await writeAuth(auth);
  }
  let shared;
  try {
    shared = await platform.sharedSession();
  } catch (error) {
    // Can't read the keychain right now: keep what we have rather than
    // signing the reader out over a transient native-messaging failure.
    if (auth.active?.accessToken) return auth;
    throw error;
  }

  const appSessionEnded = !shared?.accessToken || shared.subject !== auth.active?.subject;
  if (auth.active?.accessToken && appSessionEnded && (shared?.accessToken || isBetterSession(auth.active) || await appOwnsSession(platform))) {
    const ended = auth.active;
    auth.active = null;
    auth.pending = null;
    await writeAuth(auth);
    endServerSession(ended);
  }

  if (auth.pending?.fromApp && auth.pending.subject !== shared?.subject) {
    auth.pending = null;
    await writeAuth(auth);
  }
  if (!shared?.accessToken || auth.pending || sameSession(auth.active, shared)) return auth;
  const tokens = sharedTokens(shared);
  if (auth.active?.subject === tokens.subject) {
    // Another client refreshed this account. Invalidate any exchange using the old tokens.
    activate(auth, tokens);
    return writeAuth(auth);
  }
  const library = await libraryOwnership();
  const owner = library.subject || (auth.sessionId && auth.lastSubject);
  if (library.hasData && owner !== tokens.subject && (!containingAppPlatform() || library.subject)) {
    auth.pendingId = globalThis.crypto.randomUUID();
    auth.pending = { subject: tokens.subject, email: tokens.email, provider: tokens.provider, fromApp: true };
  } else {
    activate(auth, tokens);
  }
  return writeAuth(auth);
}

function sharedTokens(shared) {
  const tokens = tokenRecord({
    access_token: shared.accessToken,
    refresh_token: shared.refreshToken,
    id_token: shared.idToken,
    expires_in: secondsRemaining(shared.expiresAt)
  }, shared);
  if (!tokens.subject || tokens.subject !== shared.subject) throw new Error("Shared account changed");
  return tokens;
}

async function persistSafariSession(session, platform) {
  if (platform.kind === "safari-native") await platform.storeSharedSession(session);
}

export async function getAccountStatus() {
  return publicAccount(await readCurrentAuth());
}

export async function signIn({ provider: providerId = "", hasLocalData = false } = {}) {
  const provider = resolveProvider(providerId);
  const platform = getAuthPlatform();
  if (platform.kind === "safari-native") {
    const shared = await platform.sharedSession();
    if (shared?.accessToken) {
      const auth = await readCurrentAuth(platform);
      return publicAccount(auth);
    }
  }

  const redirectUri = oauthRedirectUri(platform.redirectUri("oauth2"));
  const before = await readAuth();
  const direct = await interactiveLogin(platform, provider.id, redirectUri, before.lastSubject);
  if (direct) {
    const tokens = tokenRecord(direct, { email: direct.email }, provider.id);
    const current = await readAuth();
    if (current.sessionId !== before.sessionId || current.pendingId !== before.pendingId ||
        current.active?.accessToken !== before.active?.accessToken) {
      await endServerSession(tokens);
      throw Error("Account changed during sign-in");
    }
    return activateTokens(tokens, hasLocalData, platform);
  }
  const verifier = randomValue(64);
  const state = randomValue(24);
  const authorize = new URL(`${AUTH_CONFIG.issuer}/protocol/openid-connect/auth`);
  const authorizeParams = {
    client_id: AUTH_CONFIG.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: AUTH_CONFIG.scopes,
    state,
    nonce: randomValue(24),
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256"
  };
  if (provider.idpHint) authorizeParams.kc_idp_hint = provider.idpHint;
  authorize.search = new URLSearchParams(authorizeParams).toString();

  const callbackUrl = new URL(await platform.authorize(authorize.toString()));
  if (callbackUrl.searchParams.get("state") !== state) throw new Error("Sign-in state validation failed");
  const providerError = callbackUrl.searchParams.get("error");
  if (providerError) throw new Error(callbackUrl.searchParams.get("error_description") || providerError);
  const code = callbackUrl.searchParams.get("code");
  if (!code) throw new Error("Sign-in did not return an authorization code");
  const tokenPayload = await exchangeToken({
    grant_type: "authorization_code",
    client_id: AUTH_CONFIG.clientId,
    redirect_uri: redirectUri,
    code,
    code_verifier: verifier
  });
  return activateTokens(tokenRecord(tokenPayload, {}, provider.id), hasLocalData, platform);
}

async function replaceLogin(auth, tokens, platform) {
  const previous = auth.sessionId;
  activate(auth, tokens);
  await writeAuth(auth, () => persistSafariSession(tokens, platform));
  if (previous && platform.kind !== "safari-native") {
    await clearSyncSession(previous, getApiClientIdentity()).catch(() => {});
  }
}

async function activateTokens(tokens, hasLocalData, platform) {
  if (!tokens.subject) throw new Error("Sign-in token did not identify an account");

  const auth = await readAuth();
  const library = await libraryOwnership();
  const owner = library.subject || auth.lastSubject;
  if ((hasLocalData || library.hasData) && owner && owner !== tokens.subject) {
    auth.pendingId = globalThis.crypto.randomUUID();
    auth.pending = tokens;
    await writeAuth(auth);
    return publicAccount(auth);
  }

  await replaceLogin(auth, tokens, platform);
  return publicAccount(auth);
}

export async function confirmPendingAccount(pendingId) {
  const auth = await readAuth();
  if (pendingId !== undefined && pendingId !== (auth.pendingId || "")) throw new Error("Pending account changed");
  if (!auth.pending) throw new Error("No account change is waiting for confirmation");
  const platform = getAuthPlatform();
  if (auth.pending.fromApp) {
    const shared = await platform.sharedSession();
    if (!shared?.accessToken || shared.subject !== auth.pending.subject) throw new Error("Shared account changed");
    activate(auth, sharedTokens(shared));
    await writeAuth(auth);
  } else {
    await replaceLogin(auth, auth.pending, platform);
  }
  return publicAccount(auth);
}

export async function cancelPendingAccount(pendingId) {
  const auth = await readAuth();
  if (pendingId !== undefined && pendingId !== (auth.pendingId || "")) throw new Error("Pending account changed");
  // An app-owned login may still be in use by the app. Keep the extension
  // disconnected until the user explicitly reviews the merge again.
  if (auth.pending?.fromApp) return publicAccount(auth);
  const pending = auth.pending;
  const pendingToken = pending?.refreshToken;
  auth.pending = null;
  await writeAuth(auth);
  // Keep the message alive during logout, without delaying local cancellation
  // or revoking the account that was already active on this device.
  const logout = pendingToken && pendingToken !== auth.active?.refreshToken
    ? endServerSession(pending)
    : undefined;
  const platform = getAuthPlatform();
  if (pending && platform.kind === "safari-native") {
    const shared = await platform.sharedSession();
    if (sameSession(shared, pending)) {
      if (auth.active) await platform.storeSharedSession(auth.active, pending);
      else await platform.clearSharedSession(pending);
    }
  }
  await logout;
  return publicAccount(auth);
}

let refreshInFlight = null;

function sameSession(left, right) {
  return Boolean(left) && left.subject === right.subject && left.accessToken === right.accessToken && left.refreshToken === right.refreshToken;
}

function checkAccount(auth, expected) {
  if (expected && (!auth.active || auth.active.subject !== expected.subject ||
      (auth.sessionId || "") !== expected.sessionId)) throw new Error("Account changed during synchronization");
}

export async function assertCurrentAccount(account) {
  checkAccount(await readCurrentAuth(), account);
}

/** `forceRefresh` is for a token the API refused before its stated expiry. */
export async function getAccessToken({ forceRefresh = false, account } = {}) {
  const platform = getAuthPlatform();
  const auth = await readCurrentAuth(platform);
  checkAccount(auth, account);
  if (!auth.active?.accessToken) return "";
  if (!forceRefresh && !needsRefresh(auth.active)) return auth.active.accessToken;
  if (!auth.active.refreshToken) {
    const expired = auth.active;
    auth.active = null;
    await writeAuth(auth);
    if (platform.kind === "safari-native") await platform.clearSharedSession(expired);
    return "";
  }
  // Only callers using this exact session can share the exchange. A late
  // completion from an old session must not clear a newer refresh.
  if (refreshInFlight?.sessionId === auth.sessionId && sameSession(refreshInFlight?.session, auth.active)) return refreshInFlight.promise;
  const session = { ...auth.active };
  const flight = { session, sessionId: auth.sessionId, promise: refreshTokens(session, platform, auth.sessionId) };
  refreshInFlight = flight;
  try {
    return await flight.promise;
  } finally {
    if (refreshInFlight === flight) refreshInFlight = null;
  }
}

async function refreshTokens(session, platform, sessionId) {
  async function currentSession() {
    const auth = await readCurrentAuth(platform);
    return auth.sessionId === sessionId && sameSession(auth.active, session) ? auth : null;
  }
  try {
    const direct = isBetterSession(session);
    if (direct && platform.kind === "safari-native") await platform.reserveRefresh(session);
    const refreshed = direct ? await refreshLogin(session) : await exchangeToken({
      grant_type: "refresh_token",
      client_id: AUTH_CONFIG.clientId,
      refresh_token: session.refreshToken
    });
    const next = tokenRecord(refreshed, session);
    const auth = await currentSession();
    if (!auth || next.subject !== session.subject) {
      if (isBetterSession(next)) await endServerSession(next);
      return "";
    }
    if (platform.kind === "safari-native") await platform.storeSharedSession(next, session);
    rememberSession(auth, next);
    await writeAuth(auth);
    return next.accessToken;
  } catch (error) {
    // Offline or a server fault: the session may still be good, so keep it.
    if (!error.refused) throw error;
    const current = await currentSession();
    if (current) {
      current.active = null;
      await writeAuth(current);
      if (platform.kind === "safari-native") await platform.clearSharedSession(session);
    }
    throw error;
  }
}

export async function signOut(account) {
  const platform = getAuthPlatform();
  const auth = await readAuth();
  checkAccount(auth, account);
  const active = auth.active;
  auth.active = null;
  auth.pending = null;
  await writeAuth(auth);
  if (active && platform.kind === "safari-native") await platform.clearSharedSession(active);
  // Safari schedules revocation while clearing the shared Keychain. Keep
  // web-extension workers alive for the bounded end request after local logout.
  if (!isBetterSession(active)) endServerSession(active);
  if (platform.kind !== "safari-native") {
    await Promise.all([
      isBetterSession(active) && endServerSession(active),
      clearSyncSession(auth.sessionId, getApiClientIdentity()).catch(() => {})
    ]);
  }
  return publicAccount(auth);
}
