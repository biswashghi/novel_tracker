const MS_PER_SECOND = 1000;
const DEFAULT_VALIDITY_SECONDS = 300;
const CLOCK_ALLOWANCE_SECONDS = 30;
const REFRESH_LEAD_MS = 30 * MS_PER_SECOND;

// Leave room for both clock skew and the next network round trip.
// A zero lifetime is meaningful when restoring the app's session.
export function tokenDeadline(seconds, now = Date.now()) {
  return now + Math.max(0, Number(seconds ?? DEFAULT_VALIDITY_SECONDS) - CLOCK_ALLOWANCE_SECONDS) * MS_PER_SECOND;
}

export function needsRefresh(session, now = Date.now()) {
  return !(session.expiresAt > now + REFRESH_LEAD_MS);
}

export function secondsRemaining(deadline, now = Date.now()) {
  return Math.max(0, Math.ceil((Number(deadline || 0) - now) / MS_PER_SECOND));
}

export function decodeJwtPayload(token) {
  try {
    const encoded = String(token || "").split(".")[1];
    if (!encoded) return {};
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))));
  } catch {
    return {};
  }
}

export function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomValue(size = 32) {
  return base64Url(globalThis.crypto.getRandomValues(new Uint8Array(size)));
}

export async function sha256(value) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64Url(new Uint8Array(digest));
}

// Refresh keeps the revision and any pending confirmation. Activating a
// different sign-in invalidates work that started under the old revision.
export function rememberSession(auth, tokens) {
  auth.active = tokens;
  auth.lastSubject = tokens.subject;
  auth.lastEmail = tokens.email;
  auth.lastProvider = tokens.provider;
}

export function activate(auth, tokens) {
  rememberSession(auth, tokens);
  auth.sessionId = globalThis.crypto.randomUUID();
  auth.pending = null;
}
