import { AUTH_STORAGE_KEY } from "./sync-protocol.js";
import { createSerialQueue } from "./serial-queue.js";
import { browserCapabilities, getExtensionApi, requireStorageLocal } from "./extension-api.js";
import { nativeSessionRequest } from "./safari-native-messaging.js";
import { decodeJwtPayload, sha256, rememberSession } from "./session-policy.js";

export class LegacyRefreshRequired extends Error {}

export const SYNC_SESSION_KEY = "novel-tracker:sync-session";
const serialize = createSerialQueue();
const primaryQueue = createSerialQueue();

// The options page and worker can both refresh credentials. Serialize only
// the final read/check/write, never network requests or interactive login.
export function primaryWrite(work) {
  return globalThis.navigator?.locks?.request
    ? navigator.locks.request(AUTH_STORAGE_KEY, work) : primaryQueue(work);
}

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
  if (operation === "read" && result?.refreshLegacy === true) throw new LegacyRefreshRequired();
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

  // One browser storage operation transfers ownership of the refresh grant.
  // Never remove a credential in a follow-up write that could race logout.
  async function promote(record, validate) {
    if (record.provisional || !sessionId || sessionId !== record.sessionId) return;
    await validate();
    return primaryWrite(() => transfer(record));
  }

  async function transfer(record) {
    const storage = requireStorageLocal();
    const slots = await storage.get(native ? AUTH_STORAGE_KEY : [AUTH_STORAGE_KEY, SYNC_SESSION_KEY]);
    const auth = slots[AUTH_STORAGE_KEY];
    const previous = auth?.active;
    if (!previous || auth.pending || auth.sessionId !== sessionId || previous.subject !== record.subject ||
        previous.provider !== record.provider || (!native && !same(slots[SYNC_SESSION_KEY], record)) ||
        decodeJwtPayload(previous.accessToken).iss === record.issuer) return;
    const { accessToken, refreshToken, expiresAt, subject, provider } = record;
    if (native) {
      // Keychain is authoritative. Re-read after a lost reply and never end
      // either login on an ambiguous result. The next app read can recover it.
      await keychain("promote", sessionId, record, record).catch(() => {});
      const { session } = await nativeSessionRequest(getExtensionApi().runtime, { type: "novel-tracker.auth.get" });
      if (session?.subject !== subject || session.provider !== provider ||
          session.accessToken !== accessToken || session.refreshToken !== refreshToken) return;
    }
    auth.revision = crypto.randomUUID();
    rememberSession(auth, { accessToken, refreshToken, expiresAt, subject, provider,
      email: previous.email, name: previous.name, idToken: "" });
    // A failed acknowledgement can mean the write succeeded. Only a matching
    // readback permits closing the old session. Never revoke the new grant here.
    const update = { [AUTH_STORAGE_KEY]: auth };
    if (!native) update[SYNC_SESSION_KEY] = null;
    await storage.set(update).catch(() => {});
    const saved = await storage.get(native ? AUTH_STORAGE_KEY : [AUTH_STORAGE_KEY, SYNC_SESSION_KEY]);
    const current = saved[AUTH_STORAGE_KEY];
    if (current?.sessionId === sessionId && current.active?.refreshToken === refreshToken &&
        current.active.accessToken === accessToken && !saved[SYNC_SESSION_KEY]) return previous;
  }

  return {
    promote: (...args) => serialize(() => promote(...args)),
    read: () => serialize(read),
    discard: prior => serialize(() => discard(prior)),
    replace: (...args) => serialize(() => replace(...args))
  };
}
