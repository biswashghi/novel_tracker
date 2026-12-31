import { AUTH_STORAGE_KEY } from "./sync-protocol.js";
import { createSerialQueue } from "./serial-queue.js";
import { browserCapabilities, getExtensionApi, requireStorageLocal } from "./extension-api.js";
import { nativeSessionRequest } from "./safari-native-messaging.js";
import { decodeJwtPayload, sha256 } from "./session-policy.js";

export const SYNC_SESSION_KEY = "novel-tracker:sync-session";
const serialize = createSerialQueue();

// The Safari app recreates its in-memory extension API on every page load.
// A Keychain credential can be reused only with the same shared login. The
// extension and app each rotate their own refresh token in a separate slot.
async function keychain(operation, sessionId, prior, record) {
  const key = AUTH_STORAGE_KEY;
  const current = (await requireStorageLocal().get(key))[key];
  const expected = current?.active;
  const claims = decodeJwtPayload(expected?.accessToken);
  if (!sessionId || current?.sessionId !== sessionId || !claims.sid || claims.sub !== expected?.subject) {
    throw new Error("Cannot verify shared session");
  }
  const binding = await sha256(JSON.stringify([claims.iss, claims.sub, claims.sid]));
  const result = await nativeSessionRequest(getExtensionApi().runtime, {
    type: "novel-tracker.sync-session", operation, expected, binding,
    expectedRevision: prior?.revision || "", ...(record ? { record } : {})
  });
  if (!result?.ok) throw new Error("Sync Keychain unavailable");
  if (result.record) return { ...result.record, sessionId };
}

function same(a, b) {
  return a?.sessionId === b?.sessionId && a?.revision === b?.revision &&
    a?.refreshToken === b?.refreshToken && a?.provisional === b?.provisional;
}

export function syncSessionStore(sessionId) {
  const native = browserCapabilities().native;
  const read = native ? () => keychain("read", sessionId)
    : async () => (await requireStorageLocal().get(SYNC_SESSION_KEY))[SYNC_SESSION_KEY];
  const write = native ? (prior, value) => keychain("write", sessionId, prior, value)
    : (_, value) => requireStorageLocal().set({ [SYNC_SESSION_KEY]: value });

  async function discard(prior) {
    if (!prior || !same(await read(), prior)) return false;
    if (native) await keychain("clear", sessionId, prior);
    else await requireStorageLocal().remove(SYNC_SESSION_KEY);
    return true;
  }

  // A lost reply can mean the write succeeded. Reconcile before retrying.
  // A crash during staging leaves a non-selectable record for the next pass.
  async function replace(prior, record, guard) {
    await guard();
    if (!same(await read(), prior)) throw Error("Sync session changed");
    const staged = { ...record, revision: crypto.randomUUID(), provisional: true };
    const active = { ...staged, provisional: false };
    try {
      await write(prior, staged);
      const copy = await read();
      if (!same(copy, staged) || Object.keys(staged).some(key => staged[key] !== copy[key])) {
        throw Error("Sync credential readback failed");
      }
      await guard();
      try {
        await write(staged, active);
      } catch (error) {
        if (!same(await read(), active)) throw error;
      }
      await guard();
      if (!same(await read(), active)) throw Error("Sync session changed");
      return active;
    } catch (error) {
      const current = await read().catch(() => null);
      if (same(current, staged) || same(current, active)) await discard(current).catch(() => {});
      throw error;
    }
  }

  return {
    read: () => serialize(read),
    discard: prior => serialize(() => discard(prior)),
    replace: (...args) => serialize(() => replace(...args))
  };
}
