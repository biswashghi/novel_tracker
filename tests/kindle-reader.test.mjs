import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { chapterUrl, chapterWork, hasProse, nextChapter, paginate } from "../server/kindle/chapter.js";
import { allowRequest, renderChapter } from "../server/kindle/lightpanda.js";
import { registerReader } from "../server/kindle/reader.js";
import { browse } from "../server/kindle/library.js";
import { details, shelf } from "../server/kindle/views.js";
import { SITES, siteForUrl } from "../src/sites/index.js";
import { createSyncState, createLocalMutation, applyMutationInPlace } from "../src/lib/sync-core.js";
import { databaseTest } from "./fixtures/database.js";

const home = "https://borntobenovel.com/novel/test";
const url = home + "/chapters/ch-1";
const next = home + "/chapters/ch-2";
const paragraphs = ["<script>alert(1)</script>", "Once upon a time. ".repeat(32).trim(), "Water & stone. ".repeat(35).trim()];
const prose = () => ({ paragraphs: [...paragraphs], home, next, label: "Chapter <1>" });

for (const link of [
  home, "http://borntobenovel.com/novel/test/chapters/ch-1", "https://borntobenovel.com/series/test/1",
  "https://borntobenovel.com:444/novel/test/chapters/ch-1", "https://user@borntobenovel.com/novel/test/chapters/ch-1",
  "https://borntobenovel.com/novel/test%2Fbad/chapters/ch-1", "https://bad.borntobenovel.com/novel/test/chapters/ch-1",
  "https://borntobenovel.com.other.test/novel/test/chapters/ch-1", "https://127.0.0.1/novel/test/chapters/ch-1"
]) {
  test("reader refuses " + link, async () => {
    assert.equal(chapterUrl(link), "");
    assert.equal(await renderChapter(link), null);
  });
}

test("the renderer sees only a chapter path and cannot follow a different book or site", () => {
  assert.equal(chapterUrl(url + "?token=private#fragment"), url);
  const work = chapterWork(url, "");
  assert.equal(nextChapter(url, work, next), next);
  assert.equal(nextChapter(url, work, "https://borntobenovel.com/novel/other/chapters/ch-2"), "");
  assert.equal(nextChapter(url, work, "https://konkon.ink/read/chapter/7/text"), "");
  assert.equal(nextChapter(url, work, url), "");
});

for (const [target, type, method, allowed] of [
  [url, "document", "GET", true], [next, "document", "GET", false],
  ["https://borntobenovel.com/s/g", "fetch", "POST", false], [url, "xhr", "POST", false],
  ["https://borntobenovel.com/image", "image", "GET", false],
  ["https://localhost/admin", "fetch", "GET", false],
  ["https://borntobenovel.com.other.test/app.js", "script", "GET", false],
  ["https://borntobenovel.com/app.js", "script", "GET", true]
]) {
  test(`anonymous renderer request policy for ${method} ${type} ${target}`, () => {
    assert.equal(allowRequest(siteForUrl(url), url, { url: target, method }, type), allowed);
  });
}

test("pagination preserves paragraphs, including a long word with supplementary characters", () => {
  const text = ["a".repeat(779) + "📚".repeat(40), "Two words", "end"];
  const pages = paginate(text);
  assert.equal(pages.length, 2);
  assert.equal(pages[0][0].endsWith("📚"), true);
  assert.equal(pages.flat().join(""), text.join(""));
  assert.deepEqual(paginate(["alpha ".repeat(200).trim()]).flat().join(" "), "alpha ".repeat(200).trim());
});

function library(link = url) {
  const state = createSyncState();
  applyMutationInPlace(state, createLocalMutation(state, {
    generation: 1, novelId: "book", type: "novel.create", payload: {
      title: "Test novel", novelHomeUrl: home, event: { id: "start", url: link, label: "Chapter 1" }
    }
  }));
  return state;
}

test("eligible saved chapters offer the reader on both shelf and details only when enabled", () => {
  const state = library();
  const model = browse(state, { book: "book" });
  const session = { readerEnabled: true, csrf: "token" };
  assert.match(shelf(model, {}), /Not supported/);
  assert.match(shelf(model, session), />Read<\/button>/);
  assert.match(details(model, session, { state, sequence: 0 }, {}), />Read<\/button>/);
  assert.match(shelf(browse(library("https://borntobenovel.com/series/test/1"), {}), session), /Not supported/);
});

test("only Konkon and BornToBeNovel use the Kindle reader", () => {
  assert.deepEqual(SITES.filter(site => site.kindleReader).map(site => site.id).sort(), ["borntobenovel", "konkon"]);
  for (const link of [url, "https://konkon.ink/read/chapter/234/first"]) {
    const state = library(link);
    const model = browse(state, { book: "book" });
    const session = { readerEnabled: true, csrf: "token" };
    for (const html of [shelf(model, session), details(model, session, { state }, {})]) {
      assert.match(html, />Read<\/button>/);
      assert.doesNotMatch(html, /Not supported/);
    }
  }
});

for (const link of ["https://chikari.moe/novels/test/1", "https://chikari.moe/series/test/1",
  "https://wtr-lab.com/en/novel/123/test-book/chapter-2"]) {
  test("unsupported Kindle bookmark stays editable without offering a reader for " + link, async (t) => {
    const state = library(link);
    const model = browse(state, { book: "book" });
    const session = { readerEnabled: true, csrf: "token" };
    const detail = details(model, session, { state }, {});
    for (const html of [shelf(model, session), detail]) {
      assert.match(html, />Not supported</);
      assert.doesNotMatch(html, />Read<\/button>|Continue reading|href="https:|action="\/kindle\/read/);
    }
    assert.ok(detail.includes('value="' + link + '"'));
    assert.equal(chapterUrl(link), "");
    assert.equal(await renderChapter(link), null);
    const { post } = setup(t, async () => assert.fail("unexpected render"), snapshot(state));
    assert.equal((await post({ book: "book" })).statusCode, 400);
  });
}

function snapshot(state) {
  return { query: async () => ({ rows: [{ state, sequence: 0 }] }) };
}

function setup(t, render, database = snapshot(library())) {
  const app = Fastify();
  t.after(() => app.close());
  const device = { subject: "alice", expires: Date.now() + 30000, csrf: "token" };
  const other = { ...device };
  app.decorateRequest("kindle", null);
  app.addHook("onRequest", async (req) => {
    req.kindle = req.headers.other ? other : device;
  });
  const logout = registerReader(app, {}, database, render);
  const post = (payload, headers) => app.inject({ method: "POST", url: "/kindle/read", payload, headers });
  return { post, device, logout: () => logout(device) };
}

async function openChapter(post) {
  const opened = await post({ book: "book" });
  assert.equal(opened.statusCode, 200);
  return opened.body.match(/name="next" value="([^"]+)"/)[1];
}

test("Read returns every escaped page once and retains only next-chapter metadata", async (t) => {
  const calls = [];
  const { post, device } = setup(t, async (link) => { calls.push(link); return prose(); });
  const opened = await post({ book: "book", url: "https://other.test/1" });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.headers.location, undefined);
  assert.match(opened.body, /&lt;script&gt;/);
  assert.doesNotMatch(opened.body, /<script|href="[^"]*kindle\/read|https:\/\/borntobenovel/);
  assert.equal(opened.body.match(/Water &amp; stone/g).length, 35);
  assert.match(opened.body, /href="#p2"/);
  assert.match(opened.body, /href="#p1"/);
  assert.match(opened.body, /Next chapter &amp; save/);
  assert.deepEqual(calls, [url]);
  assert.deepEqual(Object.keys(device.advance).sort(), ["book", "id", "library", "next", "record", "url", "work"]);
  assert.doesNotMatch(JSON.stringify(device), /Water|Once upon|alert/);
});

test("missing books cannot turn Read into an arbitrary URL fetch", async (t) => {
  const { post } = setup(t, async () => assert.fail("unexpected render"));
  assert.equal((await post({ book: "missing", url })).statusCode, 404);
});

test("navigation tokens belong to a single session and are replaced on reopening", async (t) => {
  const { post, logout, device } = setup(t, async () => prose());
  const id = await openChapter(post);
  assert.equal((await post({ next: id }, { other: "1" })).statusCode, 409);
  assert.notEqual(await openChapter(post), id);
  assert.equal((await post({ next: id })).statusCode, 409);
  logout();
  assert.equal(device.advance, null);
});

for (const [name, values] of [
  ["unavailable", null], ["single access panel", ["x".repeat(1000)]], ["too short", ["a", "b", "c"]],
  ["locked", ["Unlock this chapter", ...paragraphs]], ["unbounded", ["x".repeat(150001), "a", "b"]],
  ["unexpected markup object", [{}, ...paragraphs]]
]) {
  test("reader declines " + name, async (t) => {
    assert.equal(hasProse(values), false);
    const { post } = setup(t, async () => ({ ...prose(), paragraphs: values }));
    assert.equal((await post({ book: "book" })).statusCode, 422);
  });
}

test("a failed next chapter preserves the retry token and never starts a bookmark write", async (t) => {
  const { post, device } = setup(t, async (link) => link === url ? prose() : Promise.reject(new Error("timeout")));
  const id = await openChapter(post);
  assert.equal((await post({ next: "forged" })).statusCode, 409);
  assert.equal((await post({ next: id })).statusCode, 422);
  assert.equal(device.advance.id, id);
});

databaseTest("only explicit successful next-chapter navigation advances the synchronized bookmark", async (pool, t) => {
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ('alice', $1)", [library()]);
  const { post, device } = setup(t, async (link) => link === url ? prose() : { ...prose(), label: "Chapter 2", next: "" }, pool);
  const id = await openChapter(post);
  assert.equal((await pool.query("SELECT * FROM sync_mutations")).rowCount, 0);
  const moved = await post({ next: id, size: "large", url: "https://other.test/1" });
  assert.equal(moved.statusCode, 200);
  assert.match(moved.body, /Chapter 2/);
  assert.match(moved.body, /value="large" checked/);
  assert.doesNotMatch(moved.body, /name="next"/);
  assert.equal(device.advance, null);
  assert.equal((await post({ next: id })).statusCode, 409);
  const { rows: [row] } = await pool.query("SELECT state FROM sync_states WHERE subject='alice'");
  assert.equal(browse(row.state, { book: "book" }).book.continueFrom.lastReadChapterUrl, next);
  const log = await pool.query("SELECT mutation FROM sync_mutations");
  assert.equal(log.rowCount, 1);
  assert.doesNotMatch(JSON.stringify([row.state, log.rows]), /Once upon|Water|alert/);
});

test("a standalone next link must resolve to the same novel before any save", async (t) => {
  const from = "https://konkon.ink/read/chapter/234/first";
  const to = "https://konkon.ink/read/chapter/235/next";
  const { post } = setup(t, async (link) => ({
    ...prose(), next: to, home: "https://konkon.ink/read/" + (link === from ? "one" : "two")
  }), snapshot(library(from)));
  const id = await openChapter(post);
  assert.equal((await post({ next: id })).statusCode, 422);
});

test("signing out during rendering discards the result and a duplicate tap cannot launch another browser", async (t) => {
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { post, logout } = setup(t, async () => { entered.resolve(); return finish.promise; });
  const request = post({ book: "book" }).then((reply) => reply.statusCode);
  await entered.promise;
  assert.equal((await post({ book: "book" })).statusCode, 429);
  logout();
  finish.resolve(prose());
  assert.equal(await request, 401);
});

databaseTest("a bookmark moved by another device cancels Next before requesting another chapter", async (pool, t) => {
  const calls = [];
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ('alice', $1)", [library()]);
  const { post } = setup(t, async (link) => { calls.push(link); return prose(); }, pool);
  const id = await openChapter(post);
  await pool.query("UPDATE sync_states SET state = $1, sequence = sequence + 1 WHERE subject='alice'", [library(home + "/chapters/ch-3")]);
  assert.equal((await post({ next: id })).statusCode, 409);
  assert.deepEqual(calls, [url]);
  assert.equal((await pool.query("SELECT * FROM sync_mutations")).rowCount, 0);
});
