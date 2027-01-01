import Fastify from "fastify";
import { registerRequestAuth } from "../server/request-auth.js";
import { readFileSync } from "node:fs";
import { HANDOFF, SYNC_PLATFORMS, PKCE_LENGTH, isVerifier } from "../src/lib/sync-protocol.js";
import { randomValue } from "../src/lib/session-policy.js";
import { configuration } from "../server/sync-configuration.mjs";
import { retirementSender, drainRetirements } from "../server/sync-retirement.js";
import { retirementAudience, ticketSeconds } from "../server/handoff-policy.mjs";

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportSPKI, exportPKCS8, jwtVerify, SignJWT } from "jose";
import { approvedBindings, bindingFor, supportsHandoff, supportsLogin } from "../server/sync-rollout.mjs";
import { enrollment, readConfiguration } from "../server/sync-offer.js";
import { syncVerifier, VerificationUnavailable } from "../server/sync-access.js";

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
  assert.equal(supportsLogin("1.8.2", "chrome"), false);
  assert.equal(supportsLogin("1.8.3", "chrome"), true);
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
  const unavailable = async () => { throw Error("offline"); };
  await assert.rejects(syncVerifier(old, config, unavailable)(bearer, request), VerificationUnavailable);
  await assert.rejects(syncVerifier({ ...old, database: { query: unavailable } }, config, publicKey)(bearer, request), VerificationUnavailable);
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

test("later stable releases can sign in before the server is deployed, and Swift wire values match", () => {
  const { version } = JSON.parse(readFileSync("package.json"));
  for (const release of [version, "1.8.4", "1.10.0", "2.0.0"])
    for (const platform of SYNC_PLATFORMS) assert.ok(supportsLogin(release, platform), platform + " " + release);
  for (const other of ["1.8.1", "1.7.9", "0.9.9", "1.8.4.42", "1.9.0-beta", "unknown", undefined])
    assert.equal(supportsHandoff(other, "chrome"), false, other);
  const swift = readFileSync("safari-native/NativeHTTP.swift", "utf8");
  for (const value of [HANDOFF.ticket, HANDOFF.offer, HANDOFF.retry, HANDOFF.client, HANDOFF.requestMs,
    HANDOFF.path, HANDOFF.extension, 'credentialRequest("end"', request.routeOptions.url]) assert.ok(swift.includes(String(value)));
  const verifier = randomValue(HANDOFF.verifierBytes);
  assert.equal(verifier.length, PKCE_LENGTH);
  assert.ok(isVerifier(verifier));
  assert.ok(!isVerifier(verifier + "0"));
  assert.ok(!isVerifier("!".repeat(PKCE_LENGTH)));
});

test("one configuration revision controls both processes including pause and rollback", async () => {
  const pair = await generateKeyPair("ES256", { extractable: true });
  const verify = await exportSPKI(pair.publicKey), signer = await exportPKCS8(pair.privateKey);
  const revisions = new Set();
  for (const operation of ["disabled", "verify-only", "enroll"]) {
    const manifest = { operation, cohort: { mode: config.mode, bindings }, verify };
    const api = configuration(manifest, signer);
    assert.equal(api.revision, configuration(manifest).revision);
    assert.equal(api.enrollment, operation === "enroll");
    assert.equal(api.writes, operation !== "disabled");
    revisions.add(api.revision);
  }
  assert.equal(revisions.size, 3);
  const manifest = { operation: "enroll", cohort: config, verify };
  const chrome = configuration({ ...manifest, enrollmentPlatforms: ["chrome"] }, signer);
  assert.notEqual(chrome.revision, configuration(manifest, signer).revision);
  for (const platform of SYNC_PLATFORMS) {
    assert.equal(supportsHandoff("1.8.3", platform, chrome), platform === "chrome");
    assert.equal(supportsLogin("1.8.3", platform, chrome), platform === "chrome");
  }
  const offer = await enrollment(db, chrome, keycloak);
  await offer(request, { header: () => assert.fail("Firefox should receive no invitation") });
  assert.throws(() => configuration({ ...manifest, enrollmentPlatforms: ["unknown"] }));
  assert.throws(() => configuration({ operation: "enroll", cohort: config, verify, interactive:true }));
  assert.throws(() => configuration({ operation: "open" }));
  const other = await generateKeyPair("ES256", { extractable: true });
  const wrong = await exportPKCS8(other.privateKey);
  assert.throws(() => configuration({ operation: "enroll", cohort: config, verify }, wrong));
});

test("retirement retries a lost acknowledgement with a distinct signed purpose", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  let acknowledged = false, deleted = false;
  const hash = bindings[0].subjectHash;
  const db = { query: async sql => {
    if (sql.startsWith("DELETE")) deleted = true;
    return { rows: [{ hash }] };
  } };
  const send = await retirementSender({ signer: await exportPKCS8(privateKey) }, "1.8.3", async (url, init) => {
    assert.equal(url, retirementAudience);
    const ticket = new URLSearchParams(init.body).get("ticket");
    const { payload } = await jwtVerify(ticket, publicKey, { audience: url, typ: "nt-sync-retire+jwt" });
    assert.equal(payload.sub, hash);
    assert.equal(payload.exp - payload.iat, ticketSeconds);
    return Response.json({ ok: acknowledged });
  });
  await assert.rejects(drainRetirements(db, send));
  assert.equal(deleted, false);
  acknowledged = true;
  await drainRetirements(db, send);
  assert.equal(deleted, true);
});

test("an unavailable verifier short-circuits before any mutation handler runs", async () => {
  const app = Fastify();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({ sid: "session", client_id: HANDOFF.client })
    .setProtectedHeader({ alg: "RS256", typ: "at+jwt" })
    .setIssuer(origin + HANDOFF.path).setAudience(origin).setSubject(request.userSubject)
    .setIssuedAt().setExpirationTime("1m").sign(privateKey);
  let writes = 0;
  const unavailable = { query: async () => { throw Error("offline"); } };
  await registerRequestAuth(app, { database: unavailable, jwks: publicKey, issuer: keycloak,
    audience: "api", rollout: { ...config, enrollment: false }, keys: publicKey });
  app.post("/v1/sync/mutations", async () => { writes++; return {}; });
  try {
    const response = await app.inject({ method: "POST", url: "/v1/sync/mutations",
      headers: { authorization: "Bearer " + token } });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers[HANDOFF.retry], HANDOFF.legacyRetry);
    assert.equal(writes, 0);
  } finally {
    await app.close();
  }
});

test("near-expiry primary tokens cannot outlive their ticket", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const offer = await enrollment(db, { ...config, signer: await exportPKCS8(privateKey) }, keycloak);
  const now = Math.floor(Date.now() / 1000);
  const result = new Map();
  for (const remaining of [5, 20, 600]) {
    result.clear();
    await offer({ ...request, headers: { [HANDOFF.challenge]: randomValue(HANDOFF.verifierBytes) },
      verifiedSync: { ...request.verifiedSync, exp: now + remaining } }, { header: (k,v) => result.set(k,v) });
    if (remaining === 5) assert.equal(result.size, 0);
    else {
      const { payload } = await jwtVerify(result.get(HANDOFF.ticket), publicKey);
      assert.equal(payload.exp, Math.min(payload.iat + ticketSeconds, now + remaining));
    }
  }
});

test("reviewed browser directory requires an explicit release boundary and separate registration gate", async () => {
  const pair = await generateKeyPair("ES256", { extractable:true });
  const manifest = { operation:"enroll", directory:true, interactive:true, cohort:config,
    verify:await exportSPKI(pair.publicKey), enrollmentPlatforms:["chrome","firefox"] };
  const rollout = configuration(manifest,await exportPKCS8(pair.privateKey));
  assert.equal(rollout.registration,undefined);
  for (const change of [{interactive:false},{enrollmentPlatforms:undefined},{enrollmentPlatforms:["safari"]},
    {registration:true},{registration:{legacyCreationStopped:false,reserved:[]}},
    {registration:{legacyCreationStopped:true,reserved:["raw address"]}}]) {
    assert.throws(() => configuration({...manifest,...change}));
  }
  const registration = {legacyCreationStopped:true,reserved:[bindings[0].pin]};
  assert.notEqual(rollout.revision, configuration({...manifest,registration}).revision);
  const offer = await enrollment(db,rollout,keycloak);
  for (const platform of SYNC_PLATFORMS) {
    const headers = new Map();
    await offer({...request,apiClientPlatform:platform,verifiedSync:{iss:origin+"/better-auth"}},
      {header:(k,v)=>headers.set(k,v)});
    assert.equal(headers.get(HANDOFF.offer),manifest.enrollmentPlatforms.includes(platform)?HANDOFF.primary:undefined);
  }
});

test("directory verifies the session and denies pending retirement without querying legacy tables", async () => {
  const { publicKey,privateKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({sid:"browser",client_id:HANDOFF.client}).setProtectedHeader({alg:"RS256",typ:"at+jwt"})
    .setIssuer(origin+"/better-auth").setAudience(origin).setSubject(request.userSubject).setIssuedAt().setExpirationTime("1m").sign(privateKey);
  let blocked = false;
  const current = {active:true,local:false,...bindings[2]};
  const options = { database:{async query(sql) {
    assert.doesNotMatch(sql,/user_entity|federated_identity/);
    assert.match(sql,/sync_retirements/);
    return {rows:blocked?[{}]:[]};
  }}, async readIdentity(sub,proof) {
    assert.equal(sub,request.userSubject);
    assert.equal(proof.sid,"browser");
    assert.equal(proof.revision,"current");
    return current;
  }};
  const rollout = {...config,directory:true,interactive:true,revision:"current"};
  const access = syncVerifier(options,rollout,publicKey);
  const catalog = {method:"POST",routeOptions:{url:"/v1/chapters/lookup"}};
  assert.equal((await access(token,catalog)).payload.provider,"google");
  blocked=true;
  await assert.rejects(access(token,catalog),/denied/);
  blocked=false;
  current.pin=bindings[0].pin;
  await assert.rejects(access(token,catalog),/denied/);
  await assert.rejects(syncVerifier({...options,readIdentity:async()=>{throw Error("down")}},rollout,publicKey)(token,catalog),VerificationUnavailable);
});

test("all reviewed imports can enroll without a second list, including another Google reader", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable:true });
  const manifest = {operation:"enroll", cohort:{mode:"imported-v1"}, directory:true, interactive:true,
    enrollmentPlatforms:["chrome","firefox"],verify:await exportSPKI(publicKey)};
  const config = configuration(manifest, await exportPKCS8(privateKey));
  assert.throws(() => configuration({...manifest,directory:false}));
  assert.throws(() => configuration({...manifest,cohort:{...manifest.cohort,bindings:[]}}));
  for (const platform of ["safari", "safari-ios-app"]) {
    assert.throws(() => configuration({...manifest,enrollmentPlatforms:[platform]}));
  }
  const apple = configuration({...manifest,enrollmentPlatforms:["safari", "safari-ios-app"]},await exportPKCS8(privateKey));
  const appleOffer = await enrollment(db,apple,keycloak);
  for (const platform of SYNC_PLATFORMS) {
    const headers = new Map();
    await appleOffer({...request,apiClientPlatform:platform,verifiedSync:{iss:origin+"/better-auth"},
      directoryIdentity: bindings[2]}, {header:(k,v)=>headers.set(k,v)});
    assert.equal(headers.get(HANDOFF.offer),apple.enrollmentPlatforms.includes(platform)?HANDOFF.primary:undefined);
  }
  let eligible = true;
  let lookups = 0;
  const handle = await enrollment(db, config, keycloak, async (sub, proof) => {
    lookups++;
    assert.equal(sub,request.userSubject);
    assert.deepEqual(proof,{purpose:"enrollment",revision:config.revision});
    return {eligible,...bindings[2]};
  });
  async function offer(platform) {
    const headers = new Map();
    await handle({...request, verifiedSync:{...request.verifiedSync,sub:request.userSubject},apiClientPlatform:platform,
      headers:{[HANDOFF.challenge]:randomValue(HANDOFF.verifierBytes)}},{header:(k,v)=>headers.set(k,v)});
    return headers.get(HANDOFF.ticket);
  }
  for (const browser of ["chrome","firefox"]) {
    const {payload} = await jwtVerify(await offer(browser),publicKey);
    assert.equal(payload.sub,request.userSubject);
    assert.equal(payload.provider,"google");
  }
  for (const browser of ["safari","safari-ios-app","unknown"]) assert.equal(await offer(browser),undefined);
  assert.equal(lookups,2);
  eligible=false;
  assert.equal(await offer("chrome"),undefined);
});
