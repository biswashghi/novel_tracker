import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportPKCS8, jwtVerify, SignJWT } from "jose";
import { approvedBindings, bindingFor, supportsHandoff } from "../server/sync-rollout.mjs";
import { enrollment, readConfiguration } from "../server/sync-offer.js";
import { syncVerifier } from "../server/sync-access.js";

const origin = "https://api.novel.bghimire.com";
const keycloak = "https://auth.example/realms/local";
const providers = ["google", "apple", "google", "apple"];
const bindings = providers.map((provider, i) =>
  bindingFor({ provider, subject: "reader-" + i, upstream: "link-" + i }),
);
const config = { mode: "approved-v1", bindings, writes: true, enrollment: true };
const request = {
  method: "GET",
  routeOptions: { url: "/v1/sync" },
  apiClientVersion: "1.8.3",
  userSubject: "reader-2",
  apiClientPlatform: "firefox",
  query: { cursor: "0" },
  headers: {},
  verifiedSync: {
    iss: keycloak,
    typ: "Bearer",
    azp: "novel-tracker-extension",
    sid: "offline",
    exp: Math.floor(Date.now() / 1000) + 120,
  },
};
const db = {
  query: async (_, params) => {
    assert.equal(params[0], "reader-2");
    if (params[1] === "offline") return { rows: params[2] === "0" ? [{}] : [] };
    assert.deepEqual(params.slice(1), ["google", bindings[2].pin]);
    return { rows: [{ upstream: "link-2" }] };
  },
};

test("rollout is disabled without explicit permissions and accepts only reviewed bindings", async () => {
  assert.equal(readConfiguration(), null);
  assert.equal(approvedBindings(null)("reader-0"), undefined);
  const approved = approvedBindings(config);
  providers.forEach((provider, i) => assert.equal(approved("reader-" + i).provider, provider));
  assert.equal(approved("someone-else"), undefined);
  for (const bad of [null, {}, { ...bindings[0], provider: "other" }, bindings[1]]) {
    assert.throws(() => approvedBindings({ ...config, bindings: [...bindings, bad] }));
  }
  assert.throws(() => approvedBindings({ mode: "all" }));
  assert.throws(() => bindingFor({ subject: "", upstream: "link", provider: "google" }));
  const pilot = approvedBindings({
    mode: "owner-v1",
    subjects: { google: bindings[0].subjectHash, apple: bindings[1].subjectHash },
    pins: { google: bindings[0].pin, apple: bindings[1].pin },
  });
  assert.equal(pilot("reader-0").provider, "google");
  assert.equal(pilot("reader-2"), undefined);
  for (const cfg of [null, { ...config, writes: false }, { ...config, enrollment: false }]) {
    const offer = await enrollment(db, cfg, keycloak);
    await offer(request, { header: () => assert.fail() });
  }
});

test("stable clients receive invitations only for their verified identity and a current cursor", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const offer = await enrollment(db, { ...config, signer: await exportPKCS8(privateKey) }, keycloak);
  const read = async (patch) => {
    const result = new Map();
    await offer({ ...request, ...patch }, { header: (key, val) => result.set(key, val) });
    return result;
  };
  const invited = "x-novel-tracker-sync-auth",
    ticket = "x-novel-tracker-ticket";
  assert.equal(supportsHandoff("1.8.2", "chrome"), true);
  assert.equal(supportsHandoff("1.8.2", "firefox"), false);
  for (const apiClientPlatform of ["chrome", "firefox", "safari", "safari-ios-app"]) {
    assert.equal((await read({ apiClientPlatform })).get(invited), "owner-v1");
    const challenge = "x".repeat(43);
    const headers = { "x-novel-tracker-challenge": challenge };
    const { payload } = await jwtVerify((await read({ apiClientPlatform, headers })).get(ticket), publicKey, {
      issuer: origin,
      audience: origin + "/better-auth/extension/exchange",
      typ: "nt-sync-exchange+jwt",
    });
    assert.equal(payload.platform, apiClientPlatform);
    assert.equal(payload.version, "1.8.3");
    assert.equal(payload.sub, request.userSubject);
    assert.equal(payload.challenge, challenge);
    assert.equal((await read({ headers, query: { cursor: "1" } })).has(ticket), false);
  }
  for (const patch of [
    { userSubject: "outside" },
    { apiClientVersion: "1.8.3.42" },
    { apiClientPlatform: "unknown" },
    { method: "POST" },
    { routeOptions: { url: "/v1/account" } },
    { verifiedSync: { ...request.verifiedSync, provider: "apple" } },
    { verifiedSync: { ...request.verifiedSync, sid: "" } },
    { verifiedSync: { ...request.verifiedSync, exp: 1 } },
  ]) {
    assert.equal((await read(patch)).size, 0);
  }
});

test("sync authorization checks the signature, active binding, rollout and route independently", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const old = { database: db, jwks: publicKey, issuer: keycloak, audience: "api" };
  const token = (subject, issuer = origin + "/better-auth", audience = origin) =>
    new SignJWT({ sid: "login", client_id: "novel-tracker-owner" })
      .setProtectedHeader({ alg: "RS256", typ: "at+jwt" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("1m")
      .sign(privateKey);
  const verify = syncVerifier(old, config, publicKey);
  const legacy = await token("outside", keycloak, "api");
  assert.equal((await verify(legacy, request)).payload.sub, "outside");
  const bearer = await token(request.userSubject);
  const push = { method: "POST", routeOptions: { url: "/v1/sync/mutations" } };
  for (const route of [request, push])
    assert.equal((await verify(bearer, route)).payload.sub, request.userSubject);
  await assert.rejects(verify(await token("outside"), request));
  await assert.rejects(verify(bearer, { method: "DELETE", routeOptions: { url: "/v1/account" } }));
  await assert.rejects(verify(await token(request.userSubject, origin + "/better-auth", "wrong"), request));
  await assert.rejects(syncVerifier(old, null)(bearer, request));
  await assert.rejects(syncVerifier(old, { ...config, writes: false }, publicKey)(bearer, push));
  await assert.rejects(
    syncVerifier({ ...old, database: { query: async () => ({ rows: [] }) } }, config, publicKey)(bearer, request),
  );
});
