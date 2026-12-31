import { getExtensionApi, requireStorageLocal } from "./extension-api.js";
import { sendNativeMessage } from "./safari-native-messaging.js";
import { decodeJwtPayload, sha256 } from "./session-policy.js";

export const SYNC_SESSION_KEY = "novel-tracker:sync-session";
const NATIVE_TIMEOUT_MS = 5_000;

// The Safari app recreates its in-memory extension API on every page load.
// A Keychain credential can be reused only with the same shared login. The
// extension and app each rotate their own refresh token in a separate slot.
async function keychain(operation, sessionId, record) {
  const key = "novel-tracker:auth";
  const current = (await requireStorageLocal().get(key))[key];
  const expected = current?.active;
  const claims = decodeJwtPayload(expected?.accessToken);
  if (!sessionId || current?.sessionId !== sessionId || !claims.sid || claims.sub !== expected?.subject) {
    throw new Error("Cannot verify shared session");
  }
  const binding = await sha256(JSON.stringify([claims.iss, claims.sub, claims.sid]));
  let timer;
  try {
    const result = await Promise.race([
      sendNativeMessage(getExtensionApi().runtime, {
        type: "novel-tracker.sync-session", operation, expected, binding,
        ...(record ? { record } : {})
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Sync Keychain timeout")), NATIVE_TIMEOUT_MS);
      })
    ]);
    if (!result?.ok) throw new Error("Sync Keychain unavailable");
    if (result.record) return { ...result.record, sessionId };
  } finally {
    clearTimeout(timer);
  }
}

export function syncSessionStore(platform, sessionId) {
  if (platform === "safari" || platform === "safari-ios-app") {
    return {
      read: () => keychain("read", sessionId),
      write: (record) => keychain("write", sessionId, record),
      clear: () => keychain("clear", sessionId)
    };
  }
  return {
    read: async () => (await requireStorageLocal().get(SYNC_SESSION_KEY))[SYNC_SESSION_KEY],
    write: (record) => requireStorageLocal().set({ [SYNC_SESSION_KEY]: record }),
    clear: () => requireStorageLocal().remove(SYNC_SESSION_KEY)
  };
}
