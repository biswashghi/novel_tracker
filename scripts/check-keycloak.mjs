// Disposable staging realm only. Exercise the real provider with a throwaway
// signing key. Never send a code, secret, or request to Apple.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createAppleClientSecret } from "../server/apple-client-secret.js";
import { adminAccessToken } from "../server/identity-admin.js";
import { upsertAppleProvider } from "./rotate-apple-secret.mjs";

const port = process.env.NOVEL_AUTH_STAGING_PORT || "8793";
assert.match(port, /^\d+$/);
const admin = {
  baseUrl: "http://127.0.0.1:" + port,
  realm: "novel-tracker",
  clientId: "novel-tracker-admin",
  clientSecret: "novel-tracker-e2e-admin-client-secret"
};
const token = await adminAccessToken(admin);
const realm = admin.baseUrl + "/admin/realms/" + admin.realm;
async function get(path) {
  const response = await fetch(realm + path, { headers: { authorization: "Bearer " + token }, redirect: "error" });
  assert.equal(response.status, 200, path);
  return response.json();
}
const account = "/users?username=e2e-tester&exact=true";
const [user] = await get(account);
assert.ok(user?.id);
// The broker flow relies on separate identities being allowed to share an
// email. Check the actual realm policy without contacting Google or Apple.
assert.ok(user.email);
const duplicate = await fetch(realm + "/users", {
  method: "POST", redirect: "error",
  headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  body: JSON.stringify({ username: "broker-separation-test", email: user.email, enabled: false })
});
assert.equal(duplicate.status, 201, "The realm must allow separate identities with the same email");
const duplicateId = new URL(duplicate.headers.get("location")).pathname.split("/").at(-1);
assert.ok(duplicateId && duplicateId !== user.id);
const removed = await fetch(realm + "/users/" + encodeURIComponent(duplicateId), {
  method: "DELETE", redirect: "error", headers: { authorization: "Bearer " + token }
});
assert.equal(removed.status, 204);
const config = {
  configured: true, teamId: "TESTTEAM01", keyId: "TESTKEY001", servicesId: "test.example.signin",
  privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" })
};
const provider = "/identity-provider/instances/apple";
const existing = (await get("/identity-provider/instances")).find(item => item.alias === "apple");
if (existing) assert.equal(existing.config.clientId, config.servicesId, "Expected the disposable test provider");
const first = await upsertAppleProvider(admin, config, await createAppleClientSecret(config), token);
assert.equal(first, existing ? "Refreshed" : "Created");
const initial = await get(provider);
assert.equal(initial.providerId, "apple");
assert.ok(initial.internalId);
const rotated = await createAppleClientSecret(config, 3600);
assert.equal(await upsertAppleProvider(admin, config, rotated, token), "Refreshed");
const refreshed = await get(provider);
assert.equal(refreshed.internalId, initial.internalId);
assert.equal(refreshed.providerId, "apple");
assert.equal(refreshed.storeToken, true);
assert.equal((await get(account))[0].id, user.id);
const callback = await fetch(admin.baseUrl + "/realms/novel-tracker/broker/apple/endpoint", {
  method: "POST", body: new URLSearchParams({ state: "invalid", error: "access_denied" }), redirect: "manual"
});
assert.equal(callback.status, 400, "Expected the Apple form POST handler to reject invalid state");
console.log("Apple provider, in-place refresh, test account and POST callback verified.");

// Use the same offline token and logout form as the extension. The direct
// password grant is enabled only on this disposable realm.
const oidc = admin.baseUrl + "/realms/novel-tracker/protocol/openid-connect";
const form = (endpoint, fields) => fetch(oidc + endpoint, {
  method: "POST", redirect: "error",
  body: new URLSearchParams({ client_id: "novel-tracker-extension", ...fields })
});
const login = await form("/token", {
  grant_type: "password", username: "e2e-tester", password: "novel-tracker-e2e-password",
  scope: "openid offline_access"
});
assert.equal(login.status, 200);
const { refresh_token } = await login.json();
assert.ok(refresh_token);
assert.equal((await form("/logout", { refresh_token })).status, 204);
const retry = await form("/token", { grant_type: "refresh_token", refresh_token });
assert.equal(retry.status, 400);
assert.equal((await retry.json()).error, "invalid_grant");
console.log("Offline refresh token rejected after extension logout.");
