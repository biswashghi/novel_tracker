import test from "node:test";
import assert from "node:assert/strict";
import { jwt } from "./fixtures/auth.js";
import { browserStorage } from "./fixtures/browser-storage.js";

// Safari has no identity API: sign-in, the shared keychain session and HTTP
// all go through native messaging to the containing app. This stands in
// for that bridge with an in-memory keychain.

const store = new Map();
let keychain = null;
let keychainError = null;
const nativeLog = [];
const logouts = [];
let refreshGate = null;
let httpFailure = null;
let issued = 0;
let os = "ios";

function session(subject, overrides = {}) {
  return {
    accessToken: jwt({ sub: subject, email: `${subject}@example.test` }),
    refreshToken: `refresh-${subject}`,
    idToken: "",
    expiresAt: Date.now() + 10 * 60_000,
    subject,
    email: `${subject}@example.test`,
    name: "Reader",
    provider: "apple",
    ...overrides
  };
}

async function handleHttp(message) {
  const url = new URL(message.url);
  if (url.pathname.endsWith("/logout")) {
    logouts.push(new URLSearchParams(message.body).get("refresh_token"));
    return { status: 204, body: "" };
  }
  const form = new URLSearchParams(message.body);
  if (form.get("grant_type") === "refresh_token" && refreshGate) {
    refreshGate.started.resolve();
    await refreshGate.resume.promise;
  }
  if (httpFailure) return httpFailure;
  const subject = form.get("grant_type") === "refresh_token" ? form.get("refresh_token").replace(/^refresh-/, "") : "signed-in-here";
  return {
    status: 200,
    body: JSON.stringify({
      access_token: jwt({ sub: subject, email: `${subject}@example.test`, jti: `issued-${++issued}` }),
      refresh_token: `refresh-${subject}`,
      expires_in: 300
    })
  };
}

globalThis.browser = {
  storage: browserStorage(store),
  runtime: {
    async getPlatformInfo() {
      return { os };
    },
    async sendNativeMessage(_applicationId, message) {
      nativeLog.push(message.type);
      switch (message.type) {
        case "novel-tracker.auth.get":
          if (keychainError) return { error: keychainError };
          return { session: keychain };
        case "novel-tracker.auth.store":
          keychain = message.session;
          return { stored: true };
        case "novel-tracker.auth.clear":
          keychain = null;
          return { cleared: true };
        case "novel-tracker.oauth.authorize": {
          const state = new URL(message.authorizationUrl).searchParams.get("state");
          return { callbackUrl: `noveltracker://oauth/callback?code=abc&state=${state}` };
        }
        case "novel-tracker.http.request":
          return handleHttp(message);
        default:
          return { error: `unexpected ${message.type}` };
      }
    }
  }
};

const auth = await import("../src/lib/auth.js");

test.beforeEach(() => {
  store.clear();
  keychain = null;
  keychainError = null;
  nativeLog.length = 0;
  logouts.length = 0;
  refreshGate = null;
  httpFailure = null;
  issued = 0;
  os = "ios";
});

for (const [platform, initial] of [
  ["ios", "first login"], ["mac", "first login"], ["ios", "upgrade"], ["ios", "retry after Keychain error"]
]) {
  test(platform + " concurrent library and sync reads share one session on " + initial, async () => {
    os = platform;
    keychain = session("apple-reader");
    if (initial === "upgrade") store.set(auth.AUTH_STORAGE_KEY, { active: keychain });
    if (initial === "retry after Keychain error") {
      keychainError = "errSecInteractionNotAllowed";
      await assert.rejects(auth.getAccountStatus(), /errSecInteractionNotAllowed/);
      keychainError = null;
    }
    const [sync, library] = await Promise.all([auth.getAccountStatus(), auth.getAccountStatus()]);
    assert.equal(sync.signedIn, true);
    assert.equal(sync.subject, "apple-reader");
    assert.ok(sync.sessionId);
    assert.equal(library.sessionId, sync.sessionId);
    await auth.assertCurrentAccount(sync);
    assert.equal(await auth.getAccessToken({ account: sync }), keychain.accessToken);
    assert.deepEqual(logouts, []);
  });
}

for (const [platform, replacement] of [["ios", null], ["ios", "second"], ["mac", "second"]]) {
  test(platform + " invalidates a running sync after " + (replacement ? "account switch" : "sign-out"), async () => {
    os = platform;
    keychain = session("first");
    const previous = await auth.getAccountStatus();
    keychain = replacement && session(replacement);
    await assert.rejects(auth.assertCurrentAccount(previous), /Account changed/);
    await assert.rejects(auth.getAccessToken({ account: previous }), /Account changed/);
    const current = await auth.getAccountStatus();
    assert.equal(current.signedIn, Boolean(replacement));
    assert.equal(current.subject || "", replacement || "");
    assert.equal(await auth.getAccessToken(), keychain?.accessToken || "");
    assert.deepEqual(logouts, ["refresh-first"]);
  });
}

for (const cached of [false, true]) {
  test("a lost native reply releases queued Safari reads " + (cached ? "with a cached account" : "on first login"), async (t) => {
    keychain = session("first");
    const previous = cached && await auth.getAccountStatus();
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(browser.runtime, "sendNativeMessage", (_id, message) => {
      assert.equal(message.type, "novel-tracker.auth.get");
      started.resolve();
      return late.promise;
    }, { times: 1 });

    const stalled = auth.getAccountStatus();
    await started.promise;
    keychain = session("second");
    const queued = auth.getAccountStatus();
    t.mock.timers.tick(5000);
    // Match other temporary Keychain failures. No saved session means the
    // error must reach the caller, while an existing account stays signed in.
    if (cached) assert.equal((await stalled).sessionId, previous.sessionId);
    else await assert.rejects(stalled, /timed out/);
    const current = await queued;
    assert.equal(current.subject, "second");
    late.resolve({ session: session("first") });
    await auth.assertCurrentAccount(current);
    assert.equal(await auth.getAccessToken({ account: current }), keychain.accessToken);
    assert.equal((await auth.getAccountStatus()).sessionId, current.sessionId);
  });
}

for (const [platform, change] of [["ios", "locked"], ["mac", "locked"], ["mac", "empty"]]) {
  test(platform + " retains a cached session when the keychain is " + change, async () => {
    os = platform;
    keychain = session("reader");
    const account = await auth.getAccountStatus();
    if (change === "locked") keychainError = "errSecInteractionNotAllowed";
    else keychain = null;
    const current = await auth.getAccountStatus();
    assert.equal(current.signedIn, true);
    assert.equal(current.sessionId, account.sessionId);
    assert.ok(await auth.getAccessToken());
    assert.deepEqual(logouts, []);
  });
}

test("a macOS sign-in from the extension shares the session with the app", async () => {
  os = "mac";
  await auth.signIn({ provider: "apple" });
  assert.equal(keychain.subject, "signed-in-here");
  assert.equal((await auth.getAccountStatus()).signedIn, true);
});

test("a rejected macOS Keychain login cannot leave a local credential", async (t) => {
  os = "mac";
  const send = browser.runtime.sendNativeMessage;
  t.after(() => { browser.runtime.sendNativeMessage = send; });
  browser.runtime.sendNativeMessage = async (id, message) => {
    if (message.type === "novel-tracker.auth.store") {
      keychain = session("other");
      return {error:"account changed"};
    }
    return send(id, message);
  };
  await assert.rejects(auth.signIn({provider:"apple"}), /account changed/);
  assert.equal(store.get(auth.AUTH_STORAGE_KEY)?.active, undefined);
  assert.equal((await auth.getAccountStatus()).subject,"other");
});

test("on macOS a refresh writes the rotated tokens back even if the keychain had lost them", async () => {
  os = "mac";
  keychain = session("mac-reader", { expiresAt: Date.now() - 1000 });
  await auth.getAccountStatus();
  keychain = null;

  const token = await auth.getAccessToken();
  assert.ok(token);
  assert.equal(keychain.accessToken, token);
});

for (const [platform, change, replacement, refused] of [
  ["ios", "sign-out", null, false],
  ["mac", "account switch", session("other"), false],
  ["ios", "account switch", session("other"), true],
  ["mac", "token rotation", session("reader", { refreshToken: "rotated" }), true],
  ["ios", "token rotation", session("reader", { refreshToken: "rotated" }), false]
]) {
  test(`a late ${refused ? "refusal" : "refresh"} respects ${platform} ${change}`, async () => {
    os = platform;
    keychain = session("reader", { expiresAt: 1 });
    await auth.getAccountStatus();
    refreshGate = { started: Promise.withResolvers(), resume: Promise.withResolvers() };
    const pending = auth.getAccessToken();
    await refreshGate.started.promise;
    keychain = replacement;
    if (refused) httpFailure = { status: 400, body: '{"error":"invalid_grant"}' };
    refreshGate.resume.resolve();
    if (refused) await assert.rejects(pending, /400/);
    else assert.equal(await pending, "");
    assert.deepEqual(keychain, replacement);
    assert.equal((await auth.getAccountStatus()).subject, replacement?.subject || "");
    if (replacement) assert.equal(await auth.getAccessToken(), replacement.accessToken);
  });
}

test("an expired session from the keychain is refreshed, not treated as fresh", async () => {
  keychain = session("apple-reader", { expiresAt: Date.now() - 1000 });
  const before = keychain.accessToken;
  const token = await auth.getAccessToken();
  assert.ok(token);
  assert.ok(nativeLog.includes("novel-tracker.http.request"), "a refresh exchange ran");
  assert.equal(keychain.accessToken, token);
  assert.notEqual(before, token, "the stale access token isn't handed out");
  assert.equal((await auth.getAccountStatus()).signedIn, true);
});

test("canceling a pending Safari switch ends only the new session and restores the prior keychain entry", async () => {
  os = "mac";
  const active = session("original");
  keychain = session("other");
  store.set(auth.AUTH_STORAGE_KEY, { active, pending: keychain, lastSubject: active.subject });
  const result = await auth.cancelPendingAccount();
  assert.equal(result.subject, active.subject);
  assert.equal(result.needsAccountConfirmation, false);
  assert.deepEqual(keychain, active);
  assert.deepEqual(logouts, ["refresh-other"]);
});

test("only a refused refresh ends the session, not being offline", async () => {
  keychain = session("apple-reader", { expiresAt: Date.now() - 1000 });
  httpFailure = { error: "The Internet connection appears to be offline." };
  await assert.rejects(() => auth.getAccessToken(), /offline/);
  assert.equal(keychain.subject, "apple-reader");
  assert.equal((await auth.getAccountStatus()).signedIn, true);

  httpFailure = { status: 400, body: '{"error":"invalid_grant"}' };
  await assert.rejects(() => auth.getAccessToken(), /400/);
  assert.equal(keychain, null);
  assert.equal((await auth.getAccountStatus()).signedIn, false);
});

for (const choice of ["confirm", "cancel", "switch again"]) {
  test(`an app session cannot adopt another reader's library until approved — ${choice}`, async () => {
    keychain = session("first");
    await auth.getAccountStatus();
    store.set("novel-tracker:library", { version: 1, novelIds: ["book"], syncAccountSubject: "first" });
    keychain = session("second");
    const pending = await auth.getAccountStatus();
    assert.equal(pending.needsAccountConfirmation, true);
    assert.equal(pending.signedIn, false);
    assert.equal(await auth.getAccessToken(), "");
    if (choice === "confirm") {
      assert.equal((await auth.confirmPendingAccount()).subject, "second");
    } else if (choice === "cancel") {
      await auth.cancelPendingAccount();
      assert.equal(await auth.getAccessToken(), "");
      assert.equal(keychain.subject, "second");
      assert.ok(!logouts.includes("refresh-second"));
    } else {
      keychain = session("third");
      await assert.rejects(auth.confirmPendingAccount(pending.pendingId), /changed/);
      await auth.getAccountStatus();
      await assert.rejects(auth.confirmPendingAccount(pending.pendingId), /changed/);
      assert.equal(await auth.getAccessToken(), "");
    }
  });
}

for (const [owner, upgraded] of [["", false], ["", true], ["previous", true]]) {
  test(`Safari ${upgraded ? "upgrade" : "sign-in"} requests consent for ${owner || "unowned"} data`, async () => {
    keychain = session("current");
    store.set("novel-tracker:library", { version: 1, novelIds: ["book"], syncAccountSubject: owner });
    if (upgraded) store.set(auth.AUTH_STORAGE_KEY, { active: keychain, lastSubject: keychain.subject });
    const account = await auth.signIn({ provider: "apple" });
    assert.equal(account.signedIn, false);
    assert.equal(account.sharedPending, true);
    assert.equal(await auth.getAccessToken(), "");
  });
}

test("a failed legacy merge cannot resume on upgrade when Safari gains more storage", async () => {
  os = "mac";
  // 1.6.0 stored the new login before trying to queue a large library.
  // A quota error left the prior owner's library and cursor in storage.
  keychain = session("apple");
  const library = { version: 1, novelIds: ["book"], syncAccountSubject: "google", cursor: "42" };
  store.set("novel-tracker:library", library);
  store.set(auth.AUTH_STORAGE_KEY, { active: keychain, lastSubject: "apple" });
  for (let attempt = 0; attempt < 2; attempt++) {
    const account = await auth.getAccountStatus();
    assert.equal(account.signedIn, false);
    assert.equal(account.sharedPending, true);
    assert.equal(await auth.getAccessToken(), "");
    await auth.cancelPendingAccount(account.pendingId);
    assert.deepEqual(store.get("novel-tracker:library"), library);
  }
  keychain = session("google", { provider: "google" });
  assert.equal((await auth.getAccountStatus()).subject, "google");
  assert.deepEqual(store.get("novel-tracker:library"), library);
});

test("local Safari sign-out finishes even when remote logout is suspended", async () => {
  keychain = session("reader");
  const account = await auth.getAccountStatus();
  const send = browser.runtime.sendNativeMessage;
  const gate = Promise.withResolvers();
  browser.runtime.sendNativeMessage = async (app, message) => {
    if (message.type === "novel-tracker.http.request") {
      assert.ok(message.timeoutMs);
      return gate.promise;
    }
    return send(app, message);
  };
  try {
    const result = await Promise.race([
      auth.signOut(account),
      new Promise(resolve => setTimeout(() => resolve(null), 200))
    ]);
    assert.equal(result?.signedIn, false);
    assert.equal(keychain, null);
    assert.equal(store.get(auth.AUTH_STORAGE_KEY).active, null);
  } finally {
    gate.resolve({ status: 204, body: "" });
    browser.runtime.sendNativeMessage = send;
  }
});
