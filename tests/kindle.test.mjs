import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { generateKeyPair, SignJWT } from "jose";
import { registerKindle } from "../server/kindle/index.js";
import { addChapterCounts, browse, editDraft, saveEdit, webUrl } from "../server/kindle/library.js";
import { details, shelf } from "../server/kindle/views.js";
import { applyMutationInPlace, createLocalMutation, createSyncState } from "../src/lib/sync-core.js";
import { databaseTest } from "./fixtures/database.js";

const issuer = "https://auth.example.test/realms/test";
const clientId = "novel-tracker-kindle";
const csrf = (html) => html.match(/name="csrf" value="([^"]+)"/)[1];
const cookie = (response) => response.headers["set-cookie"].split(";")[0];

function add(state, id, payload, type = "novel.create") {
  applyMutationInPlace(state, createLocalMutation(state, {
    generation: 1, novelId: id, type, payload: { title: id, status: "active", ...payload }
  }));
}

function privateLibrary() {
  const state = createSyncState();
  add(state, "private book", {
    novelHomeUrl: "https://borntobenovel.com/novel/demo",
    event: { id: "start", url: "https://borntobenovel.com/novel/demo/chapters/ch-1", label: "Chapter 1" }
  });
  return state;
}

const chapterData = {
  label: "Chapter 1", paragraphs: ["First page", "Test paragraph. ".repeat(45), "The final sentence."]
};

function kindleClient(t, { renderChapter = async () => chapterData, ...options }) {
  const app = Fastify();
  t.after(() => app.close());
  app.register(registerKindle, { issuer, sites: [], renderChapter, ...options });
  const get = (cookie = "") => app.inject({ url: "/kindle", headers: { cookie } });
  const post = (path, cookie = "", form = {}) => app.inject({
    method: "POST", url: "/kindle/" + path, headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(form).toString()
  });
  return { get, post };
}

test("device client is isolated from extension login and the API audience in all realm installs", () => {
  const config = (file) => JSON.parse(readFileSync(new URL("../infra/" + file, import.meta.url))).clients
    .find((client) => client.clientId === clientId);
  const client = config("keycloak-realm.json");
  assert.deepEqual(config("keycloak-realm.e2e.json"), client);
  assert.equal(client.attributes["oauth2.device.authorization.grant.enabled"], "true");
  assert.equal(client.standardFlowEnabled || client.directAccessGrantsEnabled, false);
  assert.deepEqual(client.defaultClientScopes, ["basic"]);
  assert.ok(readFileSync(new URL("../scripts/configure-keycloak.sh", import.meta.url), "utf8").includes(JSON.stringify(client)));
});

test("server-rendered Kindle login rotates sessions, checks grants and scopes access to one subject", async (t) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setSubject("alice")
    .setIssuer(issuer).setAudience(clientId).setExpirationTime("5m").sign(privateKey);
  const state = privateLibrary();
  let polls = 0;
  const fetchImpl = async (url, { body }) => {
    assert.equal(body.get("client_id"), clientId);
    if (url.endsWith("/auth/device")) return Response.json({
      user_code: "ABCD-EFGH", device_code: "device-secret", verification_uri: issuer + "/device", expires_in: 600
    });
    assert.equal(body.get("device_code"), "device-secret");
    return Response.json(++polls === 1 ? { error: "authorization_pending" } : { id_token: token });
  };
  const statements = [];
  const { get, post } = kindleClient(t, { jwks: publicKey, fetchImpl, database: {
    // An open Kindle form outlives a deletion on another device.
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          const rows = sql.includes("FROM account_deletions") ? [{ exists: 1 }] : [];
          return { rows, rowCount: rows.length };
        },
        release() {}
      };
    },
    async query(_sql, params) {
      assert.deepEqual(params, ["alice"]);
      return { rows: [{ state, sequence: "1" }] };
    }
  } });
  assert.match((await get()).body, /Sign in with phone/);
  assert.equal((await post("save")).statusCode, 401);
  assert.equal((await post("read")).statusCode, 401);
  const start = await post("start");
  assert.match(start.headers["set-cookie"], /HttpOnly; SameSite=Lax; Secure/);
  const pending = cookie(start);
  const prompt = await get(pending);
  assert.match(prompt.body, /ABCD-EFGH/);
  assert.doesNotMatch(prompt.body, /private book|device-secret/);
  const form = { csrf: csrf(prompt.body) };
  assert.equal((await post("finish", pending)).statusCode, 403);
  assert.equal((await post("save", pending, form)).statusCode, 401);
  assert.equal((await post("read", pending, form)).statusCode, 401);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 6000);
  assert.match((await post("finish", pending, form)).body, /Waiting for approval/);
  await post("finish", pending, form);
  assert.equal(polls, 1);
  Date.now.mock.mockImplementation(() => now + 12000);
  const approved = await post("finish", pending, form);
  assert.match(approved.headers["set-cookie"], /Max-Age=28800;/);
  const signed = cookie(approved);
  assert.notEqual(signed, pending);
  assert.doesNotMatch((await get(pending)).body, /private book/);
  const library = await get(signed);
  assert.match(library.body, /private book/);
  assert.doesNotMatch(library.body, /<script/);
  assert.match(library.headers["cache-control"], /no-store/);
  assert.equal(library.headers["referrer-policy"], "no-referrer");
  assert.equal((await post("save", signed, form)).statusCode, 403);
  assert.equal((await post("read", signed, form)).statusCode, 403);
  const chapter = await post("read", signed, { csrf: csrf(library.body), book: "private book" });
  assert.equal(chapter.statusCode, 200);
  assert.match(chapter.headers["content-type"], /text\/html/);
  assert.match(chapter.headers["cache-control"], /private, no-store/);
  assert.match(chapter.headers["content-security-policy"], /form-action 'self'/);
  assert.match(chapter.body, /First page[\s\S]*href="#p2"[\s\S]*The final sentence/);
  const conflict = await post("save", signed, {
    csrf: csrf(library.body), id: "private book", library: state.deviceId, sequence: "1",
    action: "status", status: "paused"
  });
  assert.equal(conflict.statusCode, 409);
  assert.match(conflict.body, /Could not save this edit/);
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.ok(!statements.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)));
  await post("logout", signed, { csrf: csrf(library.body) });
  assert.doesNotMatch((await get(signed)).body, /private book/);
});

test("Kindle trims before truncation and preserves a space at the search boundary", () => {
  const state = createSyncState();
  const prefix = "x".repeat(99);
  add(state, "short", { title: prefix });
  add(state, "long", { title: prefix + " novel" });
  const result = browse(state, { q: "  " + prefix + " novel  " });
  assert.equal(result.filters.q, prefix + " ");
  assert.deepEqual(result.items.map((item) => item.id), ["long"]);
  assert.equal(browse(state, { q: prefix + " " }).count, 2);
});

test("library groups aliases, excludes tombstones and pages search results without unsafe markup", () => {
  const state = createSyncState();
  for (const id of ["F", "E", "D", "C", "B", "A"]) add(state, id, {});
  add(state, "alias", { aliasOf: "A", sourceSite: "Other", tags: ["Adventure"],
    event: { id: "a", label: "Chapter 2", url: "https://example.test/2" } });
  add(state, "gone", {});
  add(state, "gone", {}, "novel.delete");
  add(state, "unsafe", { title: '<img src="bad">', status: "paused", notes: "<script>unsafe()</script>",
    lastReadChapterUrl: "javascript:alert(1)" });
  const second = browse(state, { sort: "title", status: "active", page: "99" });
  assert.equal(second.total, 7);
  assert.deepEqual(second.items.map((book) => book.title), ["F"]);
  const matched = browse(state, { q: "adventure" });
  assert.equal(matched.count, 1);
  assert.match(shelf(matched, {}), /href="https:\/\/example.test\/2"/);
  const unsafe = browse(state, { book: "unsafe", status: "paused" });
  assert.equal(unsafe.count, 1);
  const html = details(unsafe, {}, { state }, {});
  assert.doesNotMatch(html, /<img|<script|javascript:/);
  assert.match(html, /&lt;script&gt;/);
  assert.equal(webUrl("https://secret@example.test/"), "");
  assert.match(shelf(browse(state, { q: "no results" }), {}), /No matching books/);
});

databaseTest("only current catalog snapshots supply badges, without changing demand", async (pool) => {
  const home = "https://www.royalroad.com/fiction/123/book";
  const recent = ["1", "2"].map((key) => ({
    key, label: "Chapter " + key, url: home + "/chapter/" + key, publishedAt: ""
  }));
  const state = createSyncState();
  add(state, "book", { novelHomeUrl: home, event: { id: "start", ...recent[0] } });
  const valid = { keys: ["1", "2"], recent };
  const rows = async () => (await pool.query("SELECT * FROM chapter_catalog")).rows;
  for (const [name, snapshot, age, outcome, expected] of [
    ["missing", null, "0 days", "ok", null],
    ["fresh", valid, "0 days", "ok", 1],
    ["stale", valid, "1 year", "ok", null],
    ["removed", valid, "0 days", "gone", null],
    ["invalid", {}, "0 days", "ok", null]
  ]) {
    await pool.query("DELETE FROM chapter_catalog");
    if (snapshot) await pool.query(`INSERT INTO chapter_catalog(site, work_id, expires_at, verified_at, outcome, snapshot)
      VALUES ('royalroad', '123', now() + interval '1 day', now() - $1::interval, $2, $3)`, [age, outcome, snapshot]);
    const { items } = browse(state, {});
    const before = await rows();
    await addChapterCounts(pool, ["royalroad"], items);
    assert.deepEqual(await rows(), before, name);
    if (expected === null) assert.equal(items[0].fresh, null, name);
    else assert.equal(items[0].fresh.count, expected, name);
  }
});

for (const [name, changes] of [
  ["stale sequence", { sequence: "1" }],
  ["another library", { library: "another-library" }],
  ["missing book", { id: "missing" }],
  ["deleted book", { id: "deleted" }]
]) {
  test("Kindle save rolls back before writing for " + name, async () => {
    const draft = editDraft({ action: "bookmark", url: "https://example.test/2", label: "Chapter 2" });
    const state = createSyncState();
    add(state, "id", {});
    add(state, "deleted", {});
    add(state, "deleted", {}, "novel.delete");
    const form = { id: "id", sequence: "2", library: state.deviceId, ...changes };
    const statements = [];
    const client = {
      query(sql) {
        statements.push(sql);
        const rows = sql.includes("FROM sync_states") ? [{ state: JSON.stringify(state), sequence: "2" }] : [];
        return { rows, rowCount: rows.length };
      },
      release() { statements.push("release"); }
    };
    assert.equal(await saveEdit({ connect: () => client }, "user", form, draft), false);
    assert.equal(statements.filter((sql) => sql.includes("pg_advisory_xact_lock")).length, 1);
    assert.equal(statements.filter((sql) => sql.includes("FROM sync_states") && sql.includes("FOR UPDATE")).length, 1);
    assert.ok(!statements.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)));
    assert.deepEqual(statements.slice(-2), ["ROLLBACK", "release"]);
  });
}

databaseTest("Kindle rolls back the state, receipt and log if a mapping redirects an edit", async (pool) => {
  const state = createSyncState();
  add(state, "book", {});
  add(state, "other", {});
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ($1, $2)", ["alice", state]);
  await pool.query(`INSERT INTO novel_id_mappings (subject, device_id, local_novel_id, canonical_novel_id)
    VALUES ('alice', 'kindle-web', 'book', 'other')`);
  const draft = editDraft({ action: "status", status: "paused" });
  const form = { id: "book", library: state.deviceId, sequence: "0" };
  const current = async () => (await pool.query("SELECT state, sequence FROM sync_states WHERE subject = 'alice'")).rows;
  const before = await current();
  assert.equal(await saveEdit(pool, "alice", form, draft), false);
  assert.deepEqual(await current(), before);
  assert.equal((await pool.query("SELECT * FROM sync_mutations")).rowCount, 0);
  assert.equal((await pool.query("SELECT * FROM sync_mutation_receipts")).rowCount, 0);
});

test("a failed Kindle write releases the lock and propagates the database failure", async () => {
  const state = createSyncState();
  add(state, "book", {});
  const operations = [];
  const failure = new Error("database unavailable");
  const client = {
    async query(sql) {
      operations.push(sql);
      if (sql.includes("FROM sync_states")) return { rows: [{ state: JSON.stringify(state), sequence: "0" }], rowCount: 1 };
      if (sql.startsWith("UPDATE sync_states")) throw failure;
      return { rows: [], rowCount: 0 };
    },
    release() { operations.push("release"); }
  };
  const form = { id: "book", library: state.deviceId, sequence: "0" };
  const draft = editDraft({ action: "status", status: "paused" });
  await assert.rejects(saveEdit({ connect: () => client }, "alice", form, draft), failure);
  assert.deepEqual(operations.slice(-2), ["ROLLBACK", "release"]);
  assert.ok(!operations.includes("COMMIT"));
});


databaseTest("two Kindle tabs cannot overwrite each other or write to a different account", async (pool) => {
  const state = createSyncState();
  add(state, "book", { notes: "keep me" });
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ($1, $2)", ["alice", state]);
  const form = { id: "book", library: state.deviceId, sequence: "0" };
  const status = editDraft({ action: "status", status: "paused" });
  assert.equal(await saveEdit(pool, "bob", form, status), false);
  const results = await Promise.all([saveEdit(pool, "alice", form, status), saveEdit(pool, "alice", form, status)]);
  assert.deepEqual(results.sort(), [false, true]);
  const mark = editDraft({ action: "bookmark", label: "Chapter 2", url: "https://example.test/2" });
  assert.equal(await saveEdit(pool, "alice", { ...form, sequence: "1" }, mark), true);
  const { rows } = await pool.query("SELECT subject, state FROM sync_states");
  assert.deepEqual(rows.map((row) => row.subject), ["alice"]);
  const { book } = browse(rows[0].state, { book: "book" });
  assert.equal(book.status, "paused");
  assert.equal(book.notes, "keep me");
  assert.equal(book.lastReadChapterLabel, "Chapter 2");
  const log = await pool.query("SELECT mutation FROM sync_mutations ORDER BY sequence");
  assert.deepEqual(log.rows.map((row) => row.mutation.type), ["novel.patch", "checkpoint.record"]);
});

const day = 86400000;

async function pairing(t, database, renderChapter) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const advance = ms => { now += ms; };
  await database.query("INSERT INTO sync_states (subject, state) VALUES ('alice', $1)", [privateLibrary()]);

  function boot(subject = "alice") {
    const { get, post } = kindleClient(t, {
      jwks: publicKey, database, renderChapter,
      fetchImpl: async (url) => url.endsWith("auth/device") ? Response.json({
        user_code: "ABCD-EFGH", device_code: "device-secret", verification_uri: issuer + "/device", expires_in: 900
      }) : Response.json({
        id_token: await new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setSubject(subject)
          .setIssuer(issuer).setAudience(clientId).setExpirationTime("5m").sign(privateKey)
      })
    });
    const start = async (remember = true) => {
      const code = await post("start", "", remember ? { remember: "1" } : {});
      assert.match(code.headers["set-cookie"], /Max-Age=600;/);
      const pending = cookie(code);
      const form = { csrf: csrf((await get(pending)).body) };
      return { pending, form };
    };
    const signIn = async (remember = true) => {
      const { pending, form } = await start(remember);
      advance(6000);
      return post("finish", pending, form);
    };
    const logout = async (key, all = "0") => post("logout", key, { csrf: csrf((await get(key)).body), all });
    const expired = async (key) => assert.match((await get(key)).body, /Sign in with phone/);
    return { get, post, start, signIn, logout, expired };
  }
  return { boot, advance };
}

databaseTest("pairing expires in ten minutes and remembering is opt-in", async (database, t) => {
  const { boot, advance } = await pairing(t, database);
  const { get, post, start, signIn, expired } = boot();
  assert.match((await get()).body, /type="checkbox" name="remember" value="1"> Remember this Kindle/);
  const { pending, form } = await start();
  advance(600000);
  assert.equal((await post("finish", pending, form)).statusCode, 401);
  const ordinary = cookie(await signIn(false));
  assert.equal((await database.query("SELECT * FROM kindle_sessions")).rowCount, 0);
  advance(day / 3);
  await expired(ordinary);
});

databaseTest("remembered devices survive restarts and renew only until the 90-day limit", async (database, t) => {
  const { boot, advance } = await pairing(t, database);
  let client = boot();
  const signed = await client.signIn();
  const created = Date.now();
  const id = cookie(signed);
  assert.match(signed.headers["set-cookie"], /^__Host-nt-kindle=r_[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
  const stored = async () => (await database.query("SELECT * FROM kindle_sessions")).rows[0];
  assert.equal((await stored()).token_hash.length, 32);
  assert.equal((await stored()).expires_at.getTime(), created + 30 * day);
  const form = { csrf: csrf((await client.get(id)).body), book: "private book" };
  client = boot();
  advance(28 * day);
  const invalid = await client.post("read", id, {});
  assert.equal(invalid.statusCode, 403);
  assert.equal(invalid.headers["set-cookie"], undefined);
  assert.equal((await stored()).expires_at.getTime(), created + 30 * day);
  const chapter = await client.post("read", id, form);
  assert.equal(chapter.statusCode, 200);
  assert.match(chapter.headers["set-cookie"], /Max-Age=2592000;/);
  assert.equal((await stored()).expires_at.getTime(), created + 58 * day);
  advance(28 * day);
  assert.match((await client.get(id)).body, /private book/);
  assert.equal((await stored()).expires_at.getTime(), created + 86 * day);
  advance(28 * day);
  assert.match((await client.get(id)).headers["set-cookie"], /Max-Age=518400;/);
  assert.equal((await stored()).expires_at.getTime(), created + 90 * day);
  advance(6 * day);
  await client.expired(id);
  const idle = cookie(await client.signIn());
  advance(30 * day);
  await client.expired(idle);
});

databaseTest("sign-out revokes one or all remembered devices for that account across instances", async (database, t) => {
  const { boot } = await pairing(t, database);
  const { get, signIn, logout, expired } = boot();
  const first = cookie(await signIn());
  const second = cookie(await signIn());
  assert.match((await logout(first)).headers["set-cookie"], /Max-Age=0;/);
  await expired(first);
  assert.match((await get(second)).body, /private book/);
  const other = cookie(await signIn());
  const bob = cookie(await boot("bob").signIn());
  assert.equal((await boot().logout(other, "1")).statusCode, 303);
  await expired(second);
  await expired(other);
  assert.match((await get(bob)).body, /Sign out/);
});

databaseTest("a duplicate tap is rejected and logout discards an in-flight chapter", async (database, t) => {
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let calls = 0;
  const { boot } = await pairing(t, database, () => {
    if (++calls > 1) return Promise.resolve(chapterData);
    entered.resolve("rendering");
    return finish.promise;
  });
  const { get, post, signIn, logout } = boot();
  const key = cookie(await signIn());
  const form = { csrf: csrf((await get(key)).body), book: "private book" };
  const reading = post("read", key, form).then(response => response.statusCode);
  assert.equal(await Promise.race([entered.promise, reading]), "rendering");
  try {
    assert.equal((await post("read", key, form)).statusCode, 429);
    await logout(key);
  } finally {
    finish.resolve(chapterData);
  }
  assert.equal(await reading, 401);
});

databaseTest("cancelling pairing during persistence leaves no remembered session", async (database, t) => {
  const { boot, advance } = await pairing(t, database);
  const { start, post } = boot();
  const { pending, form } = await start();
  advance(6000);
  const persisted = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const query = database.query.bind(database);
  t.mock.method(database, "query", async (...args) => {
    const result = await query(...args);
    persisted.resolve("persisted");
    await resume.promise;
    return result;
  }, { times: 1 });
  const finishing = Promise.resolve(post("finish", pending, form));
  assert.equal(await Promise.race([persisted.promise, finishing]), "persisted");
  try {
    assert.equal((await post("logout", pending, form)).statusCode, 303);
  } finally {
    resume.resolve();
  }
  assert.match((await finishing).headers["set-cookie"], /Max-Age=0;/);
  assert.equal((await database.query("SELECT * FROM kindle_sessions")).rowCount, 0);
});
