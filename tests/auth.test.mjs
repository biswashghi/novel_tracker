import test from "node:test";
import assert from "node:assert/strict";
import { jwt } from "./fixtures/auth.js";
import { browserStorage } from "./fixtures/browser-storage.js";

const store = new Map();
let nextSubject;
let authorizeUrl;
let nextProviderClaim;

test.beforeEach(() => {
  store.clear();
  nextSubject = "google-user-1";
  authorizeUrl = "";
  nextProviderClaim = "";
});

globalThis.browser = {
  storage: browserStorage(store),
  identity: {
    getRedirectURL(path) {
      return `https://extension-id.chromiumapp.org/${path}`;
    },
    async launchWebAuthFlow({ url }) {
      authorizeUrl = url;
      const state = new URL(url).searchParams.get("state");
      return `https://extension-id.chromiumapp.org/oauth2?code=test-code&state=${state}`;
    }
  }
};

globalThis.fetch = async () => ({
  ok: true,
  async json() {
    return {
      access_token: jwt({
        sub: nextSubject,
        email: `${nextSubject}@example.test`,
        name: "Élodie 本",
        ...(nextProviderClaim ? { provider: nextProviderClaim } : {})
      }),
      refresh_token: "refresh-token",
      expires_in: 300
    };
  },
  async text() { return ""; }
});

const auth = await import("../src/lib/auth.js");

test("Firefox uses Mozilla's stable loopback OAuth callback", () => {
  assert.equal(
    auth.oauthRedirectUri("https://firefox-addon-id.extensions.allizom.org/oauth2"),
    "http://127.0.0.1/mozoauth2/firefox-addon-id"
  );
});

// Omit the provider in the first row to exercise the default.
for (const { provider, options } of [
  { provider: "google", options: { hasLocalData: true } },
  { provider: "apple", options: { provider: "apple", hasLocalData: false } }
]) {
  test(`${provider} sign-in uses PKCE and records the requested provider without a realm claim`, async () => {
    nextSubject = `${provider}-user-1`;
    const account = await auth.signIn(options);
    const query = new URL(authorizeUrl).searchParams;
    assert.equal(query.get("response_type"), "code");
    assert.equal(query.get("code_challenge_method"), "S256");
    assert.equal(query.get("kc_idp_hint"), provider);
    assert.equal(account.signedIn, true);
    assert.equal(account.name, "Élodie 本");
    assert.equal(account.email, `${nextSubject}@example.test`);
    assert.equal(account.provider, provider);
  });

  test(`a different account is held pending until confirmed (Google to ${provider})`, async () => {
    await auth.signIn({ hasLocalData: false });
    await auth.signOut();
    nextSubject = `${provider}-user-2`;
    const pending = await auth.signIn({ provider, hasLocalData: true });
    assert.equal(pending.signedIn, false);
    assert.equal(pending.needsAccountConfirmation, true);
    assert.equal(pending.pendingEmail, `${nextSubject}@example.test`);
    assert.equal(pending.pendingProvider, provider);
    const confirmed = await auth.confirmPendingAccount();
    assert.equal(confirmed.signedIn, true);
    assert.equal(confirmed.subject, nextSubject);
  });
}

test("the realm's provider claim outranks the button that was tapped", async () => {
  nextProviderClaim = "apple";
  const account = await auth.signIn({ provider: "google", hasLocalData: false });
  assert.equal(account.provider, "apple");
});

async function signInExpired({ provider = "google", refreshable = true } = {}) {
  nextSubject = `${provider}-user-3`;
  await auth.signIn({ provider, hasLocalData: false });
  const { active } = store.get(auth.AUTH_STORAGE_KEY);
  active.expiresAt = Date.now() - 1000;
  if (!refreshable) delete active.refreshToken;
}

test("concurrent expired-token calls share a single refresh exchange", async (t) => {
  await signInExpired();
  const request = t.mock.method(globalThis, "fetch");
  const tokens = await Promise.all([auth.getAccessToken(), auth.getAccessToken(), auth.getAccessToken()]);
  assert.equal(request.mock.callCount(), 1);
  assert.match(String(request.mock.calls[0].arguments[1].body), /grant_type=refresh_token/);
  assert.ok(tokens[0]);
  assert.equal(new Set(tokens).size, 1);
});

test("an unrefreshable expired session is cleared instead of handed out", async () => {
  await signInExpired({ refreshable: false });
  assert.equal(await auth.getAccessToken(), "");
  assert.equal(store.get(auth.AUTH_STORAGE_KEY).active, null);
});

test("the provider survives a token refresh without a provider claim", async () => {
  await signInExpired({ provider: "apple" });
  await auth.getAccessToken();
  assert.equal(store.get(auth.AUTH_STORAGE_KEY).active.provider, "apple");
});

test("an unknown provider is refused before any browser window opens", async () => {
  await assert.rejects(
    () => auth.signIn({ provider: "facebook", hasLocalData: false }),
    /Unknown sign-in provider: facebook/
  );
  assert.equal(authorizeUrl, "");
});

test("canceling a switch sends only the pending token to logout and keeps the active account", async (t) => {
  const active = { subject: "original", accessToken: "active", refreshToken: "keep" };
  store.set(auth.AUTH_STORAGE_KEY, { active, pending: { subject: "other", refreshToken: "cancel" }, lastSubject: "original" });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push([url, options.method, Object.fromEntries(new URLSearchParams(options.body))]);
    return new Response(null, { status: 204 });
  });
  const result = await auth.cancelPendingAccount();
  assert.equal(result.subject, "original");
  assert.equal(result.needsAccountConfirmation, false);
  assert.deepEqual(store.get(auth.AUTH_STORAGE_KEY).active, active);
  await auth.cancelPendingAccount();
  assert.deepEqual(requests, [[auth.AUTH_CONFIG.issuer + "/protocol/openid-connect/logout", "POST", {
    client_id: auth.AUTH_CONFIG.clientId, refresh_token: "cancel"
  }]]);
});

test("canceling while offline still clears the pending sign-in and stays signed out", async (t) => {
  store.set(auth.AUTH_STORAGE_KEY, { pending: { refreshToken: "cancel" }, lastSubject: "original" });
  const request = t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const result = await auth.cancelPendingAccount();
  assert.equal(request.mock.callCount(), 1);
  assert.equal(result.signedIn, false);
  assert.equal(result.needsAccountConfirmation, false);
  assert.equal(result.lastSubject, "original");
});

for (const switchAccount of [false, true]) {
  const action = switchAccount ? "switching accounts" : "signing out";
  test(`a late refresh is ignored after ${action}`, async (t) => {
    const original = globalThis.fetch;
    nextSubject = "first";
    await auth.signIn({ hasLocalData: false });
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let exchanges = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (!String(options.body).includes("grant_type=refresh_token")) return original(url, options);
      const sub = nextSubject;
      if (++exchanges === 1) {
        started.resolve();
        await gate.promise;
      }
      return { ok: true, json: async () => ({ access_token: jwt({ sub }), refresh_token: "rotated-" + sub }) };
    });
    const pending = auth.getAccessToken({ forceRefresh: true });
    await started.promise;
    await auth.signOut();
    if (switchAccount) {
      nextSubject = "second";
      await auth.signIn({ hasLocalData: false });
      const second = auth.getAccessToken({ forceRefresh: true });
      gate.resolve();
      assert.equal(await second, jwt({ sub: "second" }));
      assert.equal(exchanges, 2);
    } else {
      gate.resolve();
    }
    assert.equal(await pending, "");
    assert.equal((await auth.getAccountStatus()).subject, switchAccount ? "second" : "");
  });
}
