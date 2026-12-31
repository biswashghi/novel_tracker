import test from "node:test";
import assert from "node:assert/strict";
import { AUTH_STORAGE_KEY } from "../src/lib/sync-protocol.js";
import { jwt } from "./fixtures/auth.js";
import { browserStorage } from "./fixtures/browser-storage.js";
import { API_BASE_URL } from "../src/lib/config.js";
import { syncAuthorization, clearSyncSession, SYNC_SESSION_KEY } from "../src/lib/sync-auth.js";
import { accountDisplay, syncStatus, SYNC_STATUS } from "../src/lib/sync-status.js";
import { tokenDeadline, needsRefresh } from "../src/lib/session-policy.js";

const issuer = API_BASE_URL + "/better-auth";
const identity = { platform: "chrome", version: "1.8.3" };
const account = { sessionId: "one", subject: "reader", provider: "google" };
const state = { libraryId: "library", syncAccountSubject: "reader", cursor: "24", pendingMutations: [] };
const offer = "x-novel-tracker-sync-auth";
const legacy = async () => "keycloak";
const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.browser;
});

function setup({ platform = "chrome", provider = "google", claims, data, primary, noOffer, noTicket, rejectGrant, makeStale, changed } = {}) {
  const store = new Map();
  globalThis.browser = { storage: browserStorage(store), identity: {} };
  const calls = [];
  let issued = 0;
  let switched = false;
  globalThis.fetch = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push(new URL(url).pathname);
    if (url.endsWith("/first")) return Response.json({}, { headers: noOffer ? {} : { [offer]: "owner-v1" } });
    assert.equal(headers.get("x-novel-tracker-client-version"), identity.version);
    assert.equal(headers.get("x-novel-tracker-client-platform"), platform);
    assert.equal(headers.get("x-novel-tracker-api-version"), "1");
    if (url.includes("/v1/sync")) {
      const challenge = headers.get("x-novel-tracker-challenge");
      if (challenge) {
        assert.equal(challenge.length, 43);
        assert.equal(headers.get("authorization"), "Bearer keycloak");
      } else {
        if (makeStale) switched = true;
        if (headers.get(offer)) assert.equal(headers.get(offer), "committed");
      }
      return Response.json({ ...state, mutations: [], hasMore: false, ...(challenge ? {} : data) },
        { headers: challenge && !noTicket ? { "x-novel-tracker-ticket": "test" } : primary ? { [offer]: "primary" } : {} });
    }
    const form = new URLSearchParams(init.body);
    assert.equal(headers.has("authorization"), false);
    if (url.endsWith("/end")) return Response.json({});
    if (rejectGrant) return new Response("", { status: 503 });
    if (url.endsWith("/exchange")) {
      assert.equal(form.get("ticket"), "test");
      assert.equal(form.get("code_verifier").length, 43);
    } else {
      assert.equal(form.get("refresh_token"), "refresh-" + issued);
    }
    issued++;
    return Response.json({
      provider, expires_in: 300, refresh_token: "refresh-" + issued,
      access_token: jwt({ iss: issuer, sub: account.subject, client_id: "novel-tracker-owner",
        aud: [API_BASE_URL, issuer + "/oauth2/userinfo"], exp: Date.now() / 1000 + 300, sid: "s", serial: issued, ...claims })
    });
  };
  const pass = (changes = {}) => syncAuthorization({
    account: { ...account, provider }, identity: { ...identity, platform }, legacy, guard: async () => {
      if (switched) throw Error("switched");
    }, readState: async () => changed || state, ...changes
  });
  async function attempt(initial = state) {
    const auth = pass();
    assert.equal(await auth.getAccessToken(), "keycloak");
    await auth.fetchImpl(API_BASE_URL + "/first", {});
    return auth.afterSync(initial);
  }
  return { pass, attempt, store, calls };
}

for (const provider of ["google", "apple"]) {
  test(provider + " switches only after refresh and a verified cursor, then survives another sync pass", async () => {
    const { pass, attempt, store, calls } = setup({ provider });
    await attempt();
    const saved = store.get(SYNC_SESSION_KEY);
    assert.equal(saved.refreshToken, "refresh-2");
    assert.equal(await pass().getAccessToken(), saved.accessToken);
    assert.equal(calls.at(-1), "/v1/sync");
    saved.expiresAt = 0;
    assert.notEqual(await pass().getAccessToken(), saved.accessToken);
    assert.equal(store.get(SYNC_SESSION_KEY).refreshToken, "refresh-3");
    await clearSyncSession("another", identity);
    assert.ok(store.has(SYNC_SESSION_KEY));
    await clearSyncSession(account.sessionId, identity);
    assert.equal(calls.at(-1), "/better-auth/extension/end");
    assert.equal(store.size, 0);
  });
}

for (const [label, patch] of Object.entries({
  "different subject": { claims: { sub: "other" } }, "wrong audience": { claims: { aud: "other" } },
  "wrong issuer": { claims: { iss: "other" } }, "missing ticket": { noTicket: true }, "server unavailable": { rejectGrant: true },
  "cursor changed": { data: { cursor: "25" } }, "wrong library": { data: { libraryId: "different" } },
  "snapshot required": { data: { snapshot: true } }, "local save during exchange": { changed: { ...state, pendingMutations: [{}] } },
  "account switch during exchange": { makeStale: true }
})) {
  test("retain Keycloak after " + label, async () => {
    const { attempt, store } = setup(patch);
    await assert.rejects(attempt());
    assert.equal(store.size, 0);
  });
}

test("default and dirty profiles never request a grant", async () => {
  const disabled = setup({ noOffer: true });
  await disabled.attempt();
  assert.deepEqual(disabled.calls, ["/first"]);
  const pending = setup();
  await pending.attempt({ ...state, pendingMutations: [{}] });
  assert.deepEqual(pending.calls, ["/first"]);
  assert.equal(pending.pass({ identity: { platform: "unknown" } }).getAccessToken, legacy);
  assert.equal(pending.pass({ account: { ...account, needsAccountConfirmation: true } }).getAccessToken, legacy);
});

test("a removed verifier retries with the original session and cannot re-enroll in that pass", async () => {
  const { pass, attempt, store } = setup();
  await attempt();
  const auth = pass();
  assert.notEqual(await auth.getAccessToken(), "keycloak");
  assert.equal(await auth.getAccessToken({ forceRefresh: true }), "keycloak");
  await auth.fetchImpl(API_BASE_URL + "/first", {});
  await auth.afterSync(state);
  assert.ok(store.has(SYNC_SESSION_KEY));
});

test("token deadlines preserve zero and allow for skew and the refresh round trip", () => {
  assert.equal(tokenDeadline(0, 0), 0);
  const deadline = tokenDeadline(undefined, 0);
  assert.equal(deadline, 270000);
  assert.equal(needsRefresh({ expiresAt: deadline }, 239999), false);
  assert.equal(needsRefresh({ expiresAt: deadline }, 240000), true);
});

for (const [title, user, sync, expected] of [
  ["local", {}, {}, "No account needed"],
  ["pending", { sharedPending: true }, {}, "Review account before syncing"],
  ["busy", { signedIn: true }, syncStatus(SYNC_STATUS.busy), "Synchronizing…"],
  ["error", { signedIn: true }, syncStatus(SYNC_STATUS.failed, "Offline"), "Sync paused · Offline"],
  ["ready", { signedIn: true }, {}, "Ready to sync"],
  ["saved", { signedIn: true }, syncStatus(SYNC_STATUS.saved), "Synced now"]
]) test("account display " + title, () => {
  assert.equal(accountDisplay(user, sync, () => "now").detail, expected);
});

test("a refresh outage falls back for this pass without erasing a usable session", async () => {
  const { pass, attempt, store } = setup();
  await attempt();
  const record = store.get(SYNC_SESSION_KEY);
  record.expiresAt = 0;
  const online = globalThis.fetch;
  globalThis.fetch = async () => { throw Error("offline"); };
  const retry = pass();
  assert.equal(await retry.getAccessToken(), "keycloak");
  assert.equal(await retry.getAccessToken(), "keycloak");
  assert.equal(store.get(SYNC_SESSION_KEY).refreshToken, record.refreshToken);
  globalThis.fetch = online;
  assert.notEqual(await pass().getAccessToken(), "keycloak");
});

test("an old sign-in cannot authorize the next account", async () => {
  const { pass, attempt } = setup();
  await attempt();
  const switched = pass({ account: { ...account, sessionId: "another", subject: "other" } });
  assert.equal(await switched.getAccessToken(), "keycloak");
});

for (const platform of ["firefox", "safari", "safari-ios-app"]) {
  for (const provider of ["apple", "google"]) {
    test(platform + " can upgrade " + provider + " and rotate without exposing native credentials to the library", async () => {
      const { pass, attempt, store, calls } = setup({ provider, platform });
      let slot;
      const native = platform !== "firefox";
      const key = "novel-tracker:auth";
      if (native) {
        store.set(key, { sessionId: account.sessionId, active: { subject: account.subject, provider,
          accessToken: jwt({ sub: account.subject, sid: "old-session", iss: "old" }) } });
        delete globalThis.browser.identity;
        globalThis.browser.runtime = {
          async sendNativeMessage(_, message) {
            if (message.type === "novel-tracker.http.request") {
              assert.ok(message.restricted);
              const result = await globalThis.fetch(message.url, message);
              return { status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() };
            }
            assert.equal(message.type, "novel-tracker.sync-session");
            assert.equal(message.expected.subject, account.subject);
            assert.equal(message.binding.length, 43);
            if (message.operation === "write") slot = structuredClone(message);
            if (message.operation === "clear") slot = undefined;
            return { ok: true, record: slot?.binding === message.binding ? slot.record : undefined };
          }
        };
      }
      await attempt();
      const saved = native ? slot.record : store.get(SYNC_SESSION_KEY);
      assert.equal(saved.refreshToken, "refresh-2");
      if (native) assert.equal(store.has(SYNC_SESSION_KEY), false);
      saved.expiresAt = 0;
      assert.notEqual(await pass().getAccessToken(), saved.accessToken);
      assert.equal(calls.at(-1), "/better-auth/extension/refresh");
      if (native) {
        const auth = store.get(key);
        auth.sessionId = "reopened";
        const fresh = () => pass({ account: { ...account, provider, sessionId: auth.sessionId } });
        assert.equal(await fresh().getAccessToken(), slot.record.accessToken);
        auth.active.accessToken = jwt({ sub: account.subject, sid: "different", iss: "old" });
        assert.equal(await fresh().getAccessToken(), "keycloak");
      }
    });
  }
}

for (const platform of ["safari", "safari-ios-app"]) {
  for (const lostReply of [false, true]) {
    test(platform + " promotes only after matching shared readback, lost reply " + lostReply, async () => {
      const { store, attempt } = setup({ platform, primary:true });
      const previous = { subject:account.subject, provider:account.provider, refreshToken:"legacy-grant",
        accessToken:jwt({sub:account.subject, sid:"legacy-session", iss:"old"}) };
      store.set(AUTH_STORAGE_KEY,{ active:previous, sessionId:account.sessionId });
      delete browser.identity;
      let slot, shared = previous;
      browser.runtime = {
        async sendNativeMessage(_, message) {
          if (message.type === "novel-tracker.http.request") {
            const result = await globalThis.fetch(message.url, message);
            return { status:result.status, headers:Object.fromEntries(result.headers), body:await result.text() };
          }
          if (message.type === "novel-tracker.auth.get") return {session:shared};
          assert.equal(message.type, "novel-tracker.sync-session");
          if (message.operation === "write") slot = message.record;
          if (message.operation === "promote") {
            assert.equal(message.expectedRevision,slot.revision);
            assert.deepEqual(message.expected,previous);
            assert.equal(slot.provisional,false);
            if (lostReply) {
              shared = slot;
              slot = undefined;
              throw Error("reply lost after native commit");
            }
            shared = { ...previous,subject:"switched" };
            return {error:"changed"};
          }
          return { ok:true, record:slot };
        }
      };
      assert.deepEqual(await attempt(),lostReply ? previous : undefined);
      const saved = store.get(AUTH_STORAGE_KEY);
      assert.equal(saved.sessionId,account.sessionId);
      assert.equal(saved.active.refreshToken,lostReply ? "refresh-2" : "legacy-grant");
      assert.equal(store.has(SYNC_SESSION_KEY),false);
    });
  }
}

for (const recovered of [true, false]) {
  test("Mac private login refreshes once and rechecks the shared login, recovered=" + recovered, async () => {
    const { pass, store } = setup({ platform: "safari" });
    const active = { subject: account.subject, provider: account.provider,
      accessToken: jwt({ sub: account.subject, sid: "legacy", iss: "old" }) };
    store.set(AUTH_STORAGE_KEY, { sessionId: account.sessionId, active });
    let reads = 0, refreshes = 0;
    delete browser.identity;
    browser.runtime = {
      async sendNativeMessage(_, message) {
        if (message.type === "novel-tracker.http.request") {
          return { status: 200, headers: { [offer]: "owner-v1" }, body: "{}" };
        }
        reads++;
        return recovered && reads > 1 ? { ok: true } : { refreshLegacy: true };
      }
    };
    let exchanges = 0;
    const auth = pass({
      legacy: async options => { if (options?.forceRefresh) refreshes++; return "keycloak"; },
      transport: { async exchange() { exchanges++; throw Error("stop at exchange"); } }
    });
    assert.equal(await auth.getAccessToken(), "keycloak");
    await auth.fetchImpl(API_BASE_URL + "/first", {});
    if (recovered) await assert.rejects(auth.afterSync(state), /stop at exchange/);
    else await auth.afterSync(state);
    assert.equal(reads, 2);
    assert.equal(refreshes, 1);
    assert.equal(exchanges, Number(recovered));
  });
}

test("no native keychain does not prevent legacy sync", async () => {
  const { pass } = setup({ platform: "safari" });
  assert.equal(await pass().getAccessToken(), "keycloak");
});

test("a rejected refresh clears only the expired grant and keeps the Keycloak session", async () => {
  const { pass, attempt, store } = setup();
  await attempt();
  store.get(SYNC_SESSION_KEY).expiresAt = 0;
  globalThis.fetch = async () => Response.json({ error: "invalid_grant" }, { status: 403 });
  assert.equal(await pass().getAccessToken(), "keycloak");
  assert.equal(store.has(SYNC_SESSION_KEY), false);
});

test("an empty account can upgrade without creating a library, but a local-only book prevents that", async () => {
  const blank = { ...state, libraryId: "", cursor: "0", novels: {} };
  const { pass, attempt, calls } = setup({ changed: blank });
  const send = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const response = await send(url, options);
    if (!url.includes("/v1/sync?")) return response;
    return Response.json({ mutations: [], hasMore: false, cursor: "0" }, { headers: response.headers });
  };
  await attempt({ ...blank, novels: { local: {} } });
  assert.deepEqual(calls, ["/first"]);
  await attempt(blank);
  assert.notEqual(await pass().getAccessToken(), "keycloak");
});

test("an unreadable session is not an invitation to enroll again", async () => {
  const { attempt, calls, store } = setup();
  await attempt();
  const previous = store.get(SYNC_SESSION_KEY);
  const storage = browser.storage.local;
  const read = storage.get;
  storage.get = async () => {
    storage.get = read;
    throw new Error("storage suspended");
  };
  await attempt();
  assert.deepEqual(store.get(SYNC_SESSION_KEY), previous);
  assert.equal(calls.filter(path => path.endsWith("/exchange")).length, 1);
});

test("a failed readback cannot select a discarded candidate", async () => {
  const { attempt, pass, store, calls } = setup();
  const storage = browser.storage.local;
  const read = storage.get;
  storage.get = async key => {
    if (store.has(SYNC_SESSION_KEY)) {
      storage.get = read;
      throw Error("read unavailable");
    }
    return read(key);
  };
  await assert.rejects(attempt());
  assert.equal(await pass().getAccessToken(), "keycloak");
  assert.equal(calls.at(-1), "/better-auth/extension/end");
});

test("a concurrent replacement survives a failed adoption", async () => {
  const { attempt, store } = setup();
  const storage = browser.storage.local;
  const write = storage.set;
  storage.set = async values => {
    await write(values);
    store.set(SYNC_SESSION_KEY, { sessionId: "other", refreshToken: "other" });
    throw Error("late failure");
  };
  await assert.rejects(attempt());
  assert.equal(store.get(SYNC_SESSION_KEY).sessionId, "other");
});

test("retained Undo history is not an actionable sync blocker", async () => {
  const copy = { ...state, novels: { book: { lifecycle: "deleted" } },
    rejectedChanges: [{ mutation: { novelId: "book", type: "novel.patch" }, reason: "stale-generation" }] };
  const { attempt, store } = setup({changed: copy});
  await attempt(copy);
  assert.ok(store.has(SYNC_SESSION_KEY));
  assert.equal(copy.rejectedChanges.length, 1);
});

test("a dependency outage or ambiguous refusal preserves the grant", async () => {
  for (const status of [403, 503]) {
    const { attempt, store, pass } = setup();
    await attempt();
    const saved = store.get(SYNC_SESSION_KEY);
    saved.expiresAt = 0;
    globalThis.fetch = async () => Response.json({ error: "unavailable" }, {status});
    assert.equal(await pass().getAccessToken(), "keycloak");
    assert.deepEqual(store.get(SYNC_SESSION_KEY), saved);
  }
});

test("an acknowledged promotion survives a lost response and a failed telemetry probe", async () => {
  const { attempt, store, pass } = setup();
  const storage = browser.storage.local;
  const write = storage.set;
  storage.set = async values => {
    await write(values);
    if (values[SYNC_SESSION_KEY].provisional === false) throw Error("lost reply");
  };
  const send = globalThis.fetch;
  globalThis.fetch = (url, init) => new Headers(init.headers).get(offer) === "committed"
    ? Promise.reject(Error("offline")) : send(url, init);
  await attempt();
  const saved = store.get(SYNC_SESSION_KEY);
  assert.equal(saved.provisional, false);
  assert.equal(await pass().getAccessToken(), saved.accessToken);
});

test("a suspended provisional write and a late logout cannot replace another login", async () => {
  const { attempt, store, pass } = setup();
  await attempt();
  const saved = store.get(SYNC_SESSION_KEY);
  saved.provisional = true;
  assert.equal(await pass().getAccessToken(), "keycloak");
  assert.equal(store.has(SYNC_SESSION_KEY), false);
  store.set(SYNC_SESSION_KEY, { ...saved, provisional: false, sessionId: "another" });
  await clearSyncSession(account.sessionId, identity);
  assert.equal(await pass().getAccessToken(), "keycloak");
  assert.equal(store.get(SYNC_SESSION_KEY).sessionId, "another");
});

test("503 retries only the explicit pre-handler refusal, never an ambiguous write", async () => {
  const { SyncClient } = await import("../src/lib/sync-client.js");
  for (const retry of [true, false]) {
    const headers = retry ? { "x-novel-tracker-retry-auth": "legacy" } : {};
    const tokens = [];
    const client = new SyncClient({
      baseUrl: API_BASE_URL, clientIdentity: identity,
      getAccessToken: options => options?.forceRefresh ? "legacy" : "active",
      fetchImpl: async (_, init) => {
        tokens.push(init.headers.authorization);
        return tokens.length === 1 ? new Response("", { status: 503, headers }) : Response.json({});
      }
    });
    const send = client.request("/v1/sync/mutations", { method: "POST", body: "{}" });
    if (retry) await send;
    else await assert.rejects(send, /503/);
    assert.deepEqual(tokens, retry ? ["Bearer active", "Bearer legacy"] : ["Bearer active"]);
  }
});

test("a delayed promotion cannot overwrite a change of account after staging", async () => {
  const { pass, store } = setup();
  const session = pass({
    guard: async () => {
      const record = store.get(SYNC_SESSION_KEY);
      if (record?.provisional) {
        store.set(SYNC_SESSION_KEY, { sessionId: "replacement", refreshToken: "new" });
        throw Error("account changed");
      }
    }
  });
  await session.getAccessToken();
  await session.fetchImpl(API_BASE_URL + "/first", {});
  await assert.rejects(session.afterSync(state), /account changed/);
  assert.equal(store.get(SYNC_SESSION_KEY).sessionId, "replacement");
});

test("overlapping rotations commit only against the last observed credential", async () => {
  const { syncSessionStore } = await import("../src/lib/sync-session-store.js");
  const { attempt, store } = setup();
  await attempt();
  const slot = syncSessionStore(account.sessionId);
  const old = await slot.read();
  const rotate = value => slot.replace(old, { ...old, refreshToken: value }, async () => {});
  const [first, second] = await Promise.allSettled([rotate("first"), rotate("second")]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  assert.equal(store.get(SYNC_SESSION_KEY).refreshToken, "first");
  assert.equal(await slot.discard(old), false);
});

for (const platform of ["chrome", "firefox"]) {
  for (const upgrading of [false, true]) {
    test(platform + " promotes a " + (upgrading ? "previously adopted" : "new") + " grant only after readback", async () => {
      const { store, pass, attempt } = setup({ platform, primary:true });
      const previous = { subject:account.subject, provider:account.provider, accessToken:"legacy", refreshToken:"old", name:"Reader" };
      const primary = { active:previous, sessionId:account.sessionId };
      if (!upgrading) store.set(AUTH_STORAGE_KEY, primary);
      await attempt();
      if (upgrading) {
        assert.equal(store.get(SYNC_SESSION_KEY).refreshToken, "refresh-2");
        store.set(AUTH_STORAGE_KEY, primary);
        const auth = pass();
        await auth.getAccessToken();
        await auth.fetchImpl(API_BASE_URL + "/v1/sync?cursor=24", { headers:{
          "x-novel-tracker-api-version":"1", "x-novel-tracker-client-version":"1.8.3",
          "x-novel-tracker-client-platform":platform
        } });
        assert.deepEqual(await auth.afterSync(state), previous);
      }
      const saved = store.get(AUTH_STORAGE_KEY);
      assert.equal(saved.active.refreshToken, upgrading ? "refresh-3" : "refresh-2");
      assert.equal(saved.active.name, previous.name);
      assert.equal(saved.lastSubject, previous.subject);
      assert.equal(saved.sessionId, account.sessionId);
      assert.equal(store.get(SYNC_SESSION_KEY), null);
    });
  }
}
test("pending review, replacement login and failed storage retain the primary login", async () => {
  for (const change of [{ pending:{} }, { sessionId:"replacement" }, {}]) {
    const { store, attempt } = setup({ primary:true });
    const primary = { active:{ ...account, accessToken:"keycloak" }, sessionId:account.sessionId, ...change };
    store.set(AUTH_STORAGE_KEY, primary);
    const write = globalThis.browser.storage.local.set;
    globalThis.browser.storage.local.set = values => {
      if (values[AUTH_STORAGE_KEY]) return Promise.reject(Error("quota"));
      return write(values);
    };
    await attempt();
    assert.deepEqual(store.get(AUTH_STORAGE_KEY), primary);
    assert.equal(store.get(SYNC_SESSION_KEY).refreshToken, "refresh-2");
  }
});
