import test from "node:test";
import assert from "node:assert/strict";
import { browserStorage } from "./fixtures/browser-storage.js";
import { jwt } from "./fixtures/auth.js";
import { API_BASE_URL, AUTH_ISSUER } from "../src/lib/config.js";
import { HANDOFF, AUTH_STORAGE_KEY } from "../src/lib/sync-protocol.js";
import { sha256 } from "../src/lib/session-policy.js";
import { signIn, signOut, getAccessToken, cancelPendingAccount, getAccountStatus } from "../src/lib/auth.js";
import { deleteAccount } from "../src/lib/sync-service.js";
import { syncAuthorization } from "../src/lib/sync-auth.js";

const issuer = API_BASE_URL + HANDOFF.path;
const original = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = original; delete globalThis.browser; });

function profile({provider="google", previous="reader", firefox=false, declined, wrongState, outside} = {}) {
  const store = new Map([[AUTH_STORAGE_KEY, { active:null, lastSubject:previous }]]);
  const redirect = firefox ? "http://127.0.0.1/mozoauth2/fixture" : "https://extension.chromiumapp.org/oauth2";
  const requests = [];
  let state, challenge, count = 0;
  globalThis.browser = {
    storage: browserStorage(store),
    runtime: { ...(firefox && {getBrowserInfo:async () => ({})}), getManifest: () => ({ version:"1.8.3" }) },
    identity: {
      getRedirectURL: () => firefox ? "https://fixture.extensions.allizom.org/oauth2" : redirect,
      async launchWebAuthFlow({url}) {
        const page = new URL(url);
        if (url.startsWith(AUTH_ISSUER)) return redirect + "?code=old&state=" + page.searchParams.get("state");
        assert.equal(page.origin + page.pathname, issuer + HANDOFF.authorize);
        assert.equal(page.searchParams.get("request"), "opaque");
        assert.equal(page.searchParams.get("redirect_uri"), firefox ? redirect : null);
        return redirect + (outside ? "?error=use_keycloak" : "?code=one-time") + "&state=" + (wrongState ? "wrong" : state);
      }
    }
  };
  globalThis.fetch = async (url, options) => {
    const action = url.split("/").at(-1);
    requests.push(action);
    const form = new URLSearchParams(options.body);
    if (action === "token") {
      assert.equal(form.get("code"), "old");
      return Response.json({ access_token: jwt({sub:"ordinary",iss:AUTH_ISSUER}), refresh_token:"legacy" });
    }
    assert.equal(form.get("client_id"), HANDOFF.client);
    assert.equal(options.headers["x-novel-tracker-api-version"], "1");
    if (action === HANDOFF.loginStart) {
      assert.equal(form.get("hint"), previous ? await sha256(previous) : "");
      assert.equal(form.get("provider"), provider);
      state = form.get("state");
      challenge = form.get("code_challenge");
      return Response.json(declined ? {available:false} : {request:"opaque"});
    }
    if (action === "end") return Response.json({});
    if (action === "login") {
      assert.equal(form.get("code"), "one-time");
      assert.equal(await sha256(form.get("code_verifier")), challenge);
    } else {
      assert.equal(action, "refresh");
      assert.equal(form.get("refresh_token"), "grant-" + count);
    }
    count++;
    return Response.json({ provider, expires_in:300, refresh_token:"grant-" + count, email:"reader@example.org",
      access_token: jwt({iss:issuer,sub:"reader",client_id:HANDOFF.client,sid:"session",aud:API_BASE_URL,
        exp:Date.now()/1000+300,serial:count}) });
  };
  return {store,requests};
}

for (const provider of ["google","apple"]) {
  test(provider + " signs back in without Keycloak or a later migration", async () => {
    const { requests } = profile({provider});
    const account = await signIn({provider,hasLocalData:true});
    assert.equal(account.directLogin, true);
    assert.equal(account.subject,"reader");
    const legacy = () => getAccessToken({account});
    assert.equal(syncAuthorization({account, identity:{platform:"chrome"},legacy}).getAccessToken,legacy);
    const first = await legacy();
    assert.notEqual(await getAccessToken({account,forceRefresh:true}),first);
    await signOut(account);
    const next = await signIn({provider});
    assert.equal(next.subject, account.subject);
    assert.notEqual(next.sessionId, account.sessionId);
    assert.deepEqual(requests,["login-start","login","refresh","end","login-start","login"]);
  });
}
test("a different provider account cannot take over an existing library", async () => {
  const {requests} = profile({previous:"other"});
  const review = await signIn({provider:"google",hasLocalData:true});
  assert.equal(review.needsAccountConfirmation,true);
  assert.equal(review.signedIn,false);
  await cancelPendingAccount(review.pendingId);
  assert.equal(requests.at(-1),"end");
  assert.equal((await getAccountStatus()).lastSubject,"other");
});
test("an unsolicited callback never triggers fallback or exchange", async () => {
  const {requests} = profile({wrongState:true});
  await assert.rejects(signIn({provider:"google"}),/state validation/);
  assert.deepEqual(requests,["login-start"]);
});
test("declined enrollment or a different provider identity uses Keycloak", async () => {
  for (const patch of [{declined:true},{outside:true}]) {
    const {requests} = profile(patch);
    const account = await signIn({provider:"google"});
    assert.equal(account.subject,"ordinary");
    assert.deepEqual(requests,["login-start","token"]);
  }
});
test("temporary direct refresh failures keep the primary grant", async () => {
  const {store} = profile();
  const account = await signIn({provider:"google"});
  globalThis.fetch = async () => Response.json({error:"unavailable"},{status:503});
  await assert.rejects(getAccessToken({account,forceRefresh:true}));
  assert.equal(store.get(AUTH_STORAGE_KEY).active.refreshToken,"grant-1");
});

test("a fresh browser can discover login without inventing a previous subject", async () => {
  const { requests } = profile({previous:""});
  assert.equal((await signIn({provider:"google"})).directLogin,true);
  assert.deepEqual(requests,["login-start","login"]);
  const unavailable = profile({previous:"", declined:true});
  assert.equal((await signIn({provider:"google"})).subject,"ordinary");
  assert.deepEqual(unavailable.requests,["login-start","token"]);
});

for (const provider of ["apple", "google"]) {
  test("fresh Safari login, shared refresh and logout for " + provider, async () => {
    const { requests } = profile({provider,previous:""});
    delete browser.identity;
    let session, reserved = false, busy = true;
    browser.runtime.sendNativeMessage = async (_, message) => {
      switch (message.type) {
        case "novel-tracker.auth.get": return {session};
        case "novel-tracker.auth.store":
          session = message.session;
          return {stored:true};
        case "novel-tracker.auth.clear":
          session = null;
          return {cleared:true};
        case "novel-tracker.sync-session":
          assert.equal(message.operation,"reserveRefresh");
          assert.deepEqual(message.expected,session);
          if (busy) return {error:"rotation busy"};
          reserved = true;
          return {ok:true};
        case "novel-tracker.oauth.authorize": {
          const state = new URL(message.authorizationUrl).searchParams.get("request");
          assert.equal(state,"opaque");
          return {callbackUrl:"noveltracker://oauth/callback?code=one-time&state=" + launch};
        }
        case "novel-tracker.http.request": {
          const form = new URLSearchParams(message.body);
          if (message.url.endsWith("/login-start")) {
            assert.equal(form.get("redirect_uri"),"noveltracker://oauth/callback");
            launch = form.get("state");
          }
          const result = await fetch(message.url,message);
          return {status:result.status,body:await result.text()};
        }
        default: throw Error("Unexpected native message");
      }
    };
    let launch;
    const profileInfo = await signIn({provider});
    assert.equal(profileInfo.directLogin,true);
    await assert.rejects(getAccessToken({account:profileInfo,forceRefresh:true}),/rotation busy/);
    assert.equal(session.refreshToken,"grant-1");
    busy = false;
    await getAccessToken({account:profileInfo,forceRefresh:true});
    assert.ok(reserved);
    assert.equal(session.refreshToken,"grant-2");
    assert.deepEqual(requests,["login-start","login","refresh"]);
    await signOut(profileInfo);
    assert.equal(session,null);
  });
}

test("an Apple reauthentication challenge preserves the active account and local library", async () => {
  const {store} = profile({provider:"apple"});
  const account = await signIn({provider:"apple"});
  const before = structuredClone(store);
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method,"DELETE");
    assert.equal(url, API_BASE_URL + "/v1/account");
    return Response.json({error:"apple_reauthentication_required"},{status:409});
  };
  await assert.rejects(deleteAccount(),/sign back in with Apple/);
  assert.deepEqual(store,before);
  assert.equal((await getAccountStatus()).subject,account.subject);
});

test("Firefox receives its loopback redirect in the actual browser launch URL", async () => {
  const {requests} = profile({firefox:true,previous:""});
  assert.equal((await signIn({provider:"google"})).directLogin,true);
  assert.deepEqual(requests,["login-start","login"]);
});
