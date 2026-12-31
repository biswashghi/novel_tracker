// Disposable localhost stack only. No installed browser profile or production credentials.
import { createServer } from "node:http";
import { bindingFor } from "../../../server/sync-rollout.mjs";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createRemoteJWKSet, generateKeyPair, jwtVerify, exportPKCS8, exportSPKI } from "jose";
import pg from "pg";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { registerClient } from "../bridge.mjs";
import { getMigrations } from "better-auth/db/migration";
import { importIdentities } from "../import.mjs";
import { testEngines } from "./engines.mjs";
import { build, runBrowser } from "./browser.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const dir = process.env.BA_SECRET_DIR;
const read = (name) => readFileSync(join(dir, name), "utf8").trim();
import { extensionPlugin, extensionHandoff } from "../handoff.mjs";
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
      upstream: "fixture-" + provider,
      created: Date.now(),
    };
    entries.push(entry);
    seeds.set(provider, seed);
  }
  stage = "import";
  const options = {
    baseURL: origin,
    basePath: "/better-auth",
    secret,
    database: db,
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: { useSecureCookies: true, cookiePrefix: "nt_ba" },
    plugins: [
      extensionPlugin,
      jwt({ jwt: { issuer }, jwks: { keyPairConfig: { alg: "RS256" } } }),
      oauthProvider({
        loginPage: "/disabled",
        consentPage: "/disabled",
        resources: [origin],
        scopes: ["openid", "profile", "email", "offline_access"],
        accessTokenExpiresIn: 300,
        enforcePerClientResources: true,
      }),
    ],
  };
  await (await getMigrations(options)).runMigrations();
  const auth = betterAuth(options);
  const extra = { ...entries[0], subject: "unused", email: "extra@example.org", upstream: "other-google" };
  assert.equal((await importIdentities(db, [...entries, extra])).newBindings, 3);
  assert.equal((await importIdentities(db, entries, true)).newBindings, 2);
  assert.equal((await importIdentities(db, entries)).existing, 2);
  await assert.rejects(importIdentities(db, [{ ...extra, email: entries[0].email }], true));
  assert.equal((await importIdentities(db, [...entries, extra], true)).newBindings, 1);
  assert.equal((await importIdentities(db, [...entries, extra])).existing, 3);
  console.log("Idempotent multi-reader import, dry run and collision refusal passed");
  await registerClient(auth);
  const jwks = await (await auth.handler(new Request(issuer + "/jwks"))).json();
  assert.ok(jwks.keys[0].n && !jwks.keys[0].d);
  stage = "isolated sync API";
  const cfg = { mode: "approved-v1", bindings: entries.map(bindingFor), verify: await exportSPKI(publicKey) };
  for (const e of entries) {
    await admin.query(
      "INSERT INTO federated_identity (identity_provider,user_id,realm_id,federated_user_id,federated_username) SELECT $1,id,realm_id,$2,username FROM user_entity WHERE id=$3",
      [e.provider, e.upstream, e.subject],
    );
  }
  cpSync(join(repo, "server"), join(root, "server"), { recursive: true });
  const entrypoint = join(root, "server/index.js");
  const source = readFileSync(entrypoint, "utf8")
    .replace('host: "0.0.0.0"', 'host: "127.0.0.1"')
    .replace("const rollout = readConfiguration();", "const rollout = JSON.parse(process.env.TESTCFG);")
    .replace("jwks, issuer, audience }, rollout);", "jwks, issuer, audience }, rollout, localKeys);")
    .replace(
      "await offer(request, reply);",
      'await offer(request, reply);if(request.verifiedSync?.iss?.endsWith("/better-auth") && request.method==="POST")console.error("fixture-write")',
    );
  writeFileSync(
    entrypoint,
    `import {createLocalJWKSet} from "jose";
const localKeys=createLocalJWKSet(${JSON.stringify(jwks)});
` + source,
  );
  let writes = 0;
  apiProcess = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      PATH: process.env.PATH,
      PORT: "8792",
      KEYCLOAK_AUDIENCE: "novel-tracker-api",
      KEYCLOAK_ISSUER: kc,
      TESTCFG: JSON.stringify({ ...cfg, enrollment: true, writes: true, signer: await exportPKCS8(privateKey) }),
      DATABASE_URL: "postgres://postgres:" + read("admin") + "@127.0.0.1:18892/postgres",
    },
  });
  apiProcess.stderr.on("data", (data) => {
    if (data.toString().includes("fixture-write")) writes++;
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
  const route = await extensionHandoff(auth, db, cfg);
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
    const handled = await route(req, (status, body) => {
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
  const cursors = new Map();
  for (const phase of ["seed", "upgrade", "restart"]) {
    stage = phase;
    if (phase === "upgrade") {
      for (const part of ["src", "scripts", "package.json"])
        cpSync(join(repo, part), join(root, part), { recursive: true });
    }
    if (phase !== "restart") build(root, phase === "upgrade");
    for (const e of entries) {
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
  assert.equal(writes, 2);
  stage = "Firefox and WebKit transport";
  await testEngines(repo, entries, seeds, join(root, "engine-home"));
  assert.equal(writes, 8);
  assert.equal(
    (await db.query("SELECT count(*) n FROM ba.extension_handoff WHERE refresh_hash IS NULL")).rows[0].n,
    "6",
  );
  console.log("Both fixtures passed upgrade, browser restart, refresh and write");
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
