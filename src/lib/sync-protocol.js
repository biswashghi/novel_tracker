// Public wire values. Enrollment policy and approval data stay on the server.
export const AUTH_STORAGE_KEY = "novel-tracker:auth";
export const APPLE_PLATFORMS = Object.freeze(["safari", "safari-ios-app"]);
export const SYNC_PLATFORMS = Object.freeze(["chrome", "firefox", ...APPLE_PLATFORMS]);
export const SYNC_PROVIDERS = Object.freeze(["google", "apple"]);
export const HANDOFF = Object.freeze({
  client: "novel-tracker-owner",
  authorize: "/authorize",
  loginStart: "login-start",
  login: "login",
  path: "/better-auth",
  extension: "/extension/",
  protocol: "owner-v1",
  committed: "committed",
  primary: "primary",
  legacyRetry: "legacy",
  offer: "x-novel-tracker-sync-auth",
  challenge: "x-novel-tracker-challenge",
  ticket: "x-novel-tracker-ticket",
  expired: "invalid_grant",
  retry: "x-novel-tracker-retry-auth",
  requestMs: 8_000,
  nativeMs: 5_000,
  verifierBytes: 32
});
export const PKCE_LENGTH = Math.ceil(HANDOFF.verifierBytes * 8 / 6);
export const isVerifier = value => typeof value === "string" && value.length === PKCE_LENGTH && /^[\w-]+$/.test(value);
