import test from "node:test";
import assert from "node:assert/strict";
import { getAuthPlatform } from "../src/lib/auth-platform.js";

test("web extension identity adapter is preferred when available", async () => {
  const calls = [];
  const platform = getAuthPlatform({
    identity: {
      getRedirectURL: (path) => `https://extension.test/${path}`,
      launchWebAuthFlow: async (options) => {
        calls.push(options);
        return "https://extension.test/oauth2?code=ok";
      }
    },
    runtime: { sendNativeMessage: async () => ({}) }
  });
  assert.equal(platform.kind, "web-extension-identity");
  assert.equal(platform.redirectUri("oauth2"), "https://extension.test/oauth2");
  assert.equal(await platform.authorize("https://auth.test"), "https://extension.test/oauth2?code=ok");
  assert.deepEqual(calls, [{ url: "https://auth.test", interactive: true }]);
});

test("Chrome and Firefox platform adapters reject unsupported browsers", () => {
  assert.throws(() => getAuthPlatform({}), /This browser does not provide an interactive authentication adapter/);
  assert.throws(() => getAuthPlatform({ identity: { getRedirectURL: () => "https://example.test/oauth2" } }), /This browser does not provide an interactive authentication adapter/);
});

test("Safari native adapter uses the correct native app ID and callback contract", async () => {
  const messages = [];
  const platform = getAuthPlatform({
    runtime: {
      sendNativeMessage(applicationId, message, callback) {
        messages.push({ applicationId, message });
        if (typeof callback === "function") {
          callback(message.type === "novel-tracker.oauth.authorize"
            ? { callbackUrl: "noveltracker://oauth/callback?code=ok" }
            : message.type === "novel-tracker.auth.get" ? { session: { accessToken: "token" } } : {});
        }
        return Promise.resolve(message.type === "novel-tracker.auth.get"
          ? { session: { accessToken: "token" } }
          : {});
      }
    }
  });

  assert.equal(platform.kind, "safari-native");
  assert.equal(messages.length, 0);
  assert.equal(await platform.authorize("https://auth.test"), "noveltracker://oauth/callback?code=ok");
  const expected = await platform.sharedSession();
  assert.deepEqual(expected, { accessToken: "token" });
  const session = { accessToken: "next" };
  await platform.storeSharedSession(session, expected);
  await platform.clearSharedSession(session);

  assert.ok(messages.every(({ applicationId }) => applicationId === "app.noveltracker.extension"));
  assert.deepEqual(messages.map(({ message }) => message), [
    { type: "novel-tracker.oauth.authorize", authorizationUrl: "https://auth.test", callbackScheme: "noveltracker" },
    { type: "novel-tracker.auth.get" },
    { type: "novel-tracker.auth.store", session, expected },
    { type: "novel-tracker.auth.clear", expected: session }
  ]);
});

for (const [name, operation, response, error] of [
  ["native authorization error", "authorize", { error: "bad auth" }, /bad auth/],
  ["native session error", "sharedSession", { error: "bad auth" }, /bad auth/],
  ["missing callback", "authorize", {}, /did not return an authorization callback/],
  ["empty callback", "authorize", { callbackUrl: "" }, /did not return an authorization callback/],
  ["missing response", "authorize", undefined, /did not return an authorization callback/]
]) {
  for (const delivery of ["callback", "promise"]) {
    test("Safari rejects " + name + " via " + delivery, async () => {
      const sendNativeMessage = delivery === "callback"
        ? (_app, _message, callback) => callback(response)
        : async () => response;
      const platform = getAuthPlatform({ runtime: { sendNativeMessage } });
      await assert.rejects(platform[operation]("https://auth.test"), error);
    });
  }
}
