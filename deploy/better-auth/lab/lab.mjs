// Disposable localhost stack only. No installed browser profile or production credentials.
import { createServer } from "node:http";
import { configuration } from "../../../server/sync-configuration.mjs";
import { retirementSender, drainRetirements } from "../../../server/sync-retirement.js";
import { deleteSyncData } from "../../../server/delete-sync-data.js";
import { deleteRetainedIdentity } from "../../../server/identity-admin.js";
import { bindingFor, importPlan } from "../../../server/sync-rollout.mjs";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, readFileSync, mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createRemoteJWKSet, generateKeyPair, jwtVerify, exportPKCS8, exportSPKI } from "jose";
import pg from "pg";
import { checkDuplicate } from "./duplicate.mjs";
import { exerciseDirectory } from "./directory.mjs";
import { testProviders, loginFixture } from "./login.mjs";
import { loginRoute } from "../login.mjs";
import { initializeIssuer } from "../runtime.mjs";
import { importIdentities } from "../import.mjs";
import { testEngines } from "./engines.mjs";
import { build, runBrowser } from "./browser.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const dir = process.env.BA_SECRET_DIR;
const read = (name) => readFileSync(join(dir, name), "utf8").trim();
import { extensionHandoff } from "../handoff.mjs";
const root = mkdtempSync(join(tmpdir(), "nt-lab-"));
const origin = "https://api.novel.bghimire.com",
  issuer = origin + "/better-auth";
const kc = "http://localhost:8793/realms/novel-tracker";
const api = "http://127.0.0.1:8792";

const kcKeys = createRemoteJWKSet(new URL(kc + "/protocol/openid-connect/certs"));
const verify = async (value) =>
  (await jwtVerify(value, kcKeys, { issuer: kc, audience: "novel-tracker-api", algorithms: ["RS256"] })).payload;
const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
const base = { host: "127.0.0.1", port: 18892, connectionTimeoutMillis: 5000 };
const db = new pg.Pool({
  ...base,
  database: "better_auth",
  user: "ba_runtime",
  password: read("runtime"),
  options: "-c search_path=ba",
});
const admin = new pg.Pool({ ...base, user: "postgres", password: read("admin"), database: "postgres" });
const allowed = new Set(),
  entries = [];
let apiProcess,
  local,
  stage = "start";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = read("auth");
try {
  const archive = execFileSync(
    "git",
    ["archive", "1b232e5b24ace4544625f3c4361c55d5a605e4bf", "src", "server", "scripts", "package.json"],
    { cwd: repo, maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-xf", "-"], { cwd: root, input: archive });
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
  stage = "fixture login";
  const fixture = JSON.parse(readFileSync(join(repo, "infra/keycloak-realm.e2e.json"), "utf8")).users.filter(
    (u) => u.credentials,
  );
  const seeds = new Map();
  for (const [index, provider] of ["google", "apple"].entries()) {
    const user = fixture[index];
    const response = await fetch(kc + "/protocol/openid-connect/token", {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "novel-tracker-extension",
        username: user.username,
        password: user.credentials[0].value,
        scope: "openid email profile offline_access",
      }),
    });
    assert.equal(response.status, 200);
    const seed = await response.json();
    const check = await verify(seed.access_token);
    assert.ok(check.sid && check.azp === "novel-tracker-extension" && seed.refresh_token);
    const entry = {
      provider,
      email: user.email,
      subject: check.sub,
      upstream: 'fixture-雪-"\\-' + provider,
      created: Date.now(),
    };
    entries.push(entry);
    seeds.set(provider, seed);
  }
  stage = "import";
  const auth = await initializeIssuer(db, secret, testProviders);
  const extra = { ...entries[0], subject: "unused", email: "extra@example.org", upstream: "other-google" };
  const approved = importPlan(entries);
  const apply = rows => importIdentities(db, rows, importPlan(rows));
  assert.equal((await importIdentities(db, [...entries, extra])).newBindings, 3);
  await assert.rejects(importIdentities(db, entries, true));
  for (const drift of [{email:"changed@example.org"}, {created: 1}, {upstream:"changed"}]) {
    await assert.rejects(importIdentities(db, [{...entries[0], ...drift}, entries[1]], approved));
  }
  assert.equal((await importIdentities(db, entries, approved)).newBindings, 2);
  assert.equal((await apply(entries)).existing, 2);
  const busy = await db.connect();
  try {
    const conflict = {...extra, subject:"collision", upstream:"collision", email: entries[0].email};
    await assert.rejects(apply([extra, conflict]));
    assert.equal((await importIdentities(db, [extra])).newBindings, 1);
  } finally { busy.release(); }
  assert.equal((await apply([...entries, extra])).newBindings, 1);
  assert.equal((await importIdentities(db, [...entries, extra])).existing, 3);
  console.log("Idempotent multi-reader import, dry run and collision refusal passed");
  const jwks = await (await auth.handler(new Request(issuer + "/jwks"))).json();
  assert.ok(jwks.keys[0].n && !jwks.keys[0].d);
  stage = "isolated sync API";
  const cohort = { mode:"owner-v1", subjects:{}, pins:{} };
  for (const {provider, subjectHash, pin} of entries.map(bindingFor)) {
    cohort.subjects[provider] = subjectHash;
    cohort.pins[provider] = pin;
  }
  const manifest = { operation: "enroll", interactive: true, cohort, verify: await exportSPKI(publicKey) };
  const signer = await exportPKCS8(privateKey);
  const issuerConfig = configuration(manifest);
  const offline = await extensionHandoff(auth, { connect: async () => { throw Error("offline"); } }, issuerConfig);
  const refresh = {
    url: "/better-auth/extension/refresh", method: "POST",
    headers: {"content-type":"application/x-www-form-urlencoded", "x-novel-tracker-client-version":"1.8.3",
      "x-novel-tracker-client-platform":"chrome", "x-novel-tracker-api-version":"1"},
    async *[Symbol.asyncIterator]() { yield "client_id=novel-tracker-owner&refresh_token=missing"; }
  };
  const result = async handler => {
    let outcome;
    await handler(refresh, (status, body) => { outcome = [status, JSON.parse(body).error]; });
    return outcome;
  };
  assert.deepEqual(await result(offline), [503, "unavailable"]);
  assert.deepEqual(await result(await extensionHandoff(auth, db, issuerConfig)), [403, "invalid_grant"]);
  assert.deepEqual(await result(await extensionHandoff(auth, db,
    configuration({...manifest, operation:"disabled"}))), [503, "unavailable"]);
  console.log("Issuer distinguishes database outage, disabled service and expired grant");
  for (const e of entries) {
    await admin.query(
      "INSERT INTO federated_identity (identity_provider,user_id,realm_id,federated_user_id,federated_username) SELECT $1,id,realm_id,$2,username FROM user_entity WHERE id=$3",
      [e.provider, e.upstream, e.subject],
    );
  }
  let writes = 0;
  apiProcess = spawn(process.execPath, ["deploy/better-auth/lab/api.mjs"], {
    cwd: repo,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      PATH: process.env.PATH,
      PORT: "8792",
      KEYCLOAK_AUDIENCE: "novel-tracker-api",
      KEYCLOAK_ISSUER: kc,
      KEYCLOAK_ADMIN_URL: "http://localhost:8793",
      KEYCLOAK_ADMIN_CLIENT_ID: "novel-tracker-admin",
      KEYCLOAK_ADMIN_CLIENT_SECRET: "novel-tracker-e2e-admin-client-secret",
      TESTCFG: JSON.stringify({ manifest, signer, jwks }),
      DATABASE_URL: "postgres://postgres:" + read("admin") + "@127.0.0.1:18892/postgres",
    },
  });
  apiProcess.on("message", msg => { if (msg.event === "verified-write") writes++; });
  apiProcess.stderr.on("data", (data) => {
    const msg = data.toString().match(/(Error|SyntaxError|TypeError): [^\n]+/);
    if (msg)
      console.error(
        msg[1],
        "in local API",
        msg[0]
          .split(": ")[1]
          .replace(/[a-f0-9]{12,}/g, "...")
          .slice(0, 90),
      );
  });
  for (let i = 0; i < 70; i++) {
    if (apiProcess.exitCode !== null) throw Error("API start");
    if (
      await fetch(api + "/ready")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(150);
  }
  assert.ok(apiProcess.exitCode === null && (await fetch(api + "/ready")).ok);
  const ready = await (await fetch(api + "/ready")).json();
  assert.equal(ready.syncRevision, issuerConfig.revision);
  const outside = await fetch(kc + "/protocol/openid-connect/token", {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "novel-tracker-extension",
      username: "outside",
      password: fixture[0].credentials[0].value,
      scope: "openid email profile offline_access",
    }),
  });
  assert.equal(outside.status, 200);
  const testAccess = async (token, version, platform) => {
    const response = await fetch(api + "/v1/sync?cursor=0", {
      headers: {
        authorization: "Bearer " + token,
        "x-novel-tracker-client-version": version,
        "x-novel-tracker-client-platform": platform,
        "x-novel-tracker-api-version": "1",
      },
    });
    assert.equal(response.status, 200);
    assert.ok(
      !response.headers.has("x-novel-tracker-sync-auth") && !response.headers.has("x-novel-tracker-ticket"),
    );
  };
  const outsideToken = (await outside.json()).access_token;
  for (const platform of ["chrome", "firefox", "safari", "safari-ios-app"])
    await testAccess(outsideToken, "1.8.3", platform);
  await testAccess(seeds.get("apple").access_token, "1.8.2", "firefox");
  await testAccess(seeds.get("google").access_token, "1.8.1", "chrome");
  console.log("No invitation for outside account, 1.8.2 Firefox or older Chrome");
  let direct = await loginFixture(auth, db, issuerConfig, secret, entries);
  let route = await extensionHandoff(auth, db, issuerConfig, direct.login);
  let appleToken;
  local = createServer(async (req, res) => {
    if (req.headers.origin && allowed.has(req.headers.origin)) {
      res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Access-Control-Allow-Headers", "*");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
      }
    }
    if (await loginRoute(direct.login, req, res)) return;
    if (req.url === "/lab/authorize" && req.method === "POST") {
      try {
        let url = "";
        for await (const chunk of req) url += chunk;
        res.end(await direct.authorize(url));
      } catch (error) {
        console.error("Local provider error", error.name, error.stack.split("\n").find(s => s.includes("login.mjs:")));
        res.writeHead(400);
        res.end();
      }
      return;
    }
    const handled = await route(req, (status, body) => {
      if (req.url.endsWith("/refresh") && status === 200 && JSON.parse(body).provider === "apple" &&
          stage === "restart") appleToken = JSON.parse(body).access_token;
      console.log("Local route", req.url.split("?")[0], status);
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(body);
    });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    local.on("error", reject);
    local.listen(18894, "127.0.0.1", resolve);
  });
  stage = "direct login boundaries";
  const loginInfo = { platform:"chrome", version:"1.8.3" };
  const form = new URLSearchParams({provider:"google", redirect_uri:"https://meciopmpdehijfmbgbagndgknlmbmjoa.chromiumapp.org/oauth2",
    hint:Buffer.from(cohort.subjects.google, "hex").toString("base64url"), state:"s".repeat(43), code_challenge:"c".repeat(43)});
  const start = async patch => direct.login.start(new URLSearchParams({...Object.fromEntries(form), ...patch}), loginInfo);
  assert.equal((await start({hint:"outside"})).available,false);
  await assert.rejects(start({redirect_uri:"https://invalid.example/oauth2"}));
  const invitation = await start({});
  const mismatch = await direct.authorize(issuer + "/authorize?request=" + invitation.request, true);
  assert.equal(new URL(mismatch).searchParams.get("error"),"use_keycloak");
  const receipt = await direct.authorize(issuer + "/authorize?request=" + (await start({})).request);
  const badProof = new URLSearchParams({code:new URL(receipt).searchParams.get("code"),code_verifier:"x".repeat(43)});
  await assert.rejects(direct.login.redeem(badProof, loginInfo, {}), /Enrollment refused/);
  console.log("Outside profile, wrong provider subject, callback and PKCE checks passed");
  const cursors = new Map();
  for (const phase of ["seed", "pilot", "upgrade", "restart"]) {
    stage = phase;
    if (phase === "pilot") {
      await checkDuplicate(admin,db,entries[0]);
      const archive = execFileSync("git", ["archive", "366f683", "src", "scripts", "package.json"],
        { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
      execFileSync("tar", ["-xf", "-"], { cwd: root, input: archive });
    }
    if (phase === "upgrade") {
      for (const part of ["src", "scripts", "package.json"])
        cpSync(join(repo, part), join(root, part), { recursive: true });
    }
    if (phase !== "restart") build(root, {seed:"1.8.1.2",pilot:"1.8.2",upgrade:"1.8.3"}[phase]);
    for (const e of entries) {
      if (phase === "pilot" && e.provider === "apple") continue;
      const cursor = await runBrowser(
        root,
        e.provider,
        phase,
        phase === "seed" ? seeds.get(e.provider) : null,
        e.subject,
        allowed,
      );
      if (phase === "seed") cursors.set(e.provider, cursor);
      if (phase === "upgrade") assert.equal(cursor, cursors.get(e.provider));
      if (phase === "restart") assert.equal(cursor, cursors.get(e.provider) + 1);
    }
  }
  assert.equal(
    (await db.query("SELECT count(distinct provider) n FROM ba.extension_handoff WHERE refresh_hash IS NOT NULL"))
      .rows[0].n,
    "2",
  );
  assert.equal(writes, 4);
  stage = "Firefox and WebKit transport";
  cpSync(join(repo, "safari-native/app-bridge.js"), join(root, "safari-native/app-bridge.js"));
  for (const target of ["firefox", "safari"]) {
    execFileSync(process.execPath, ["scripts/build.mjs", "--target=" + target], { cwd: root });
  }
  await testEngines(root, entries, seeds, join(root, "engine-home"), direct.authorize);
  assert.equal(writes, 16);
  assert.equal(
    (await db.query("SELECT count(*) n FROM ba.extension_handoff WHERE refresh_hash IS NULL")).rows[0].n,
    "22", "revoked handoff and interactive grants",
  );
  console.log("Both fixtures passed upgrade, browser restart, refresh and write");
  stage = "retirement";
  assert.ok(appleToken);
  const subject = entries[0].subject;
  const count = async (pool, table) => Number((await pool.query("SELECT count(*) n FROM " + table)).rows[0].n);
  const users = 'ba."user"';
  await deleteSyncData(admin, extra.subject, { retireSync: true });
  await assert.rejects(deleteSyncData(admin, subject, { retireSync: true, deleteIdentity: async () => { throw Error("offline"); } }));
  assert.equal(await count(admin, "sync_retirements"), 0);
  assert.equal(await count(admin, "sync_states"), 2);
  await deleteSyncData(admin, subject, { retireSync: true, deleteIdentity: async () => {} });
  assert.equal(await count(admin, "sync_states"), 1);
  await assert.rejects(drainRetirements(admin, async () => { throw Error("offline"); }));
  assert.equal(await count(admin, "sync_retirements"), 1);
  assert.equal(await count(db, users), 3);
  await admin.query("UPDATE sync_retirements SET retry_at=now()");
  const send = retirementSender(configuration(manifest, signer), "1.8.3",
    (url, init) => fetch("http://127.0.0.1:18894" + new URL(url).pathname, init));
  await drainRetirements(admin, await send);
  assert.equal(await count(admin, "sync_retirements"), 0);
  assert.equal(await count(db, users), 2);
  assert.equal(await count(db, "ba.account"), 2);
  assert.equal(await count(db, "ba.extension_handoff WHERE provider='google'"), 0);
  await assert.rejects(apply(entries));
  assert.equal((await apply([{...entries[0], subject:"new-subject"}])).newBindings, 1);
  await (await send)(approved.bindings[0].subjectHash);
  assert.equal(await count(db, users), 3);
  console.log("Reset, rollback, offline retirement, retry, stale import and re-registration passed");
  const headers = {authorization:"Bearer " + appleToken, "x-novel-tracker-api-version":"1",
    "x-novel-tracker-client-version":"1.8.3", "x-novel-tracker-client-platform":"chrome"};
  const deleted = await fetch(api + "/v1/account", { method:"DELETE",headers });
  assert.equal(deleted.status,200);
  assert.equal(direct.revoked(),1);
  assert.equal((await fetch(api + "/v1/sync?cursor=0", {headers})).status,401);
  await drainRetirements(admin, await send);
  assert.equal(await count(db, "ba.apple_revocation"),0);
  assert.equal(await count(db, users),2);
  console.log("Disposable Apple account deletion revoked the provider grant and denied the outstanding access token");
  stage = "retained Keycloak account";
  const leaving = JSON.parse(Buffer.from(outsideToken.split(".")[1], "base64url")).sub;
  const userTables = (await admin.query(`SELECT table_name name FROM information_schema.columns
    WHERE table_schema='public' AND column_name='user_id'`)).rows.map(row => row.name);
  await deleteSyncData(admin, leaving, { deleteIdentity: client => deleteRetainedIdentity(client, leaving) });
  for (const table of userTables) assert.equal(await count(admin, `${table} WHERE user_id='${leaving}'`), 0, table);
  assert.equal(await count(admin, `user_entity WHERE id='${leaving}'`), 0);
  console.log("Deleted a retained account from the real Keycloak schema");
  stage = "independent identity directory";
  await exerciseDirectory({ root, auth, db, admin, signer, manifest, extra, secret, jwks,
    useTransport(next, handler) { direct = next; route = handler; }
  });
} catch (e) {
  console.error(
    "Lab stopped",
    stage,
    e.name,
    e.message
      .split("\n")[0]
      .replace(/[A-Za-z0-9_.-]{32,}/g, "...")
      .slice(0, 150),
    e.stack
      ?.split("\n")
      .find((s) => s.includes("lab.mjs:"))
      ?.slice(-28),
  );
  process.exitCode = 1;
} finally {
  local?.close();

  apiProcess?.kill("SIGTERM");
  await db.end();
  await admin.end();
  rmSync(root, { recursive: true, force: true });
}
