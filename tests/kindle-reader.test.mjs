import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { chapterUrl, chapterWork, nextChapter, paginate } from "../server/kindle/chapter.js";
import { allowRequest, renderChapter } from "../server/kindle/lightpanda.js";
import { renderChapter as requestChapter } from "../server/kindle/client.js";
import { registerReader } from "../server/kindle/reader.js";
import { browse } from "../server/kindle/library.js";
import { details, shelf } from "../server/kindle/views.js";
import { siteForUrl } from "../src/sites/index.js";
import { fixtureLibrary } from "./fixtures/library-parity.js";
import { SITE_LAYOUT_FIXTURES } from "./e2e/live/site-layouts.fixtures.js";
import { databaseTest } from "./fixtures/database.js";

const home = "https://borntobenovel.com/novel/test";
const url = home + "/chapters/ch-1";
const next = home + "/chapters/ch-2";
const paragraphs = ["<script>alert(1)</script>", "Once upon a time. ".repeat(32).trim(), "Water & stone. ".repeat(35).trim()];
const prose = () => ({ paragraphs: [...paragraphs], home, next, label: "Chapter <1>" });

test("the renderer refuses non-chapter URLs, credentials, alternate ports and unregistered hosts", async () => {
  for (const link of [home, url.replace("https:", "http:"), url.replace("https://", "https://user@"),
    url.replace(".com/", ".com:444/"), url.replace(".com/", ".com.other.test/"), url + "?secret=1"]) {
    assert.equal(await renderChapter(link), null, link);
  }
});

test("the renderer sees only a chapter path and cannot follow a different book or site", () => {
  assert.equal(chapterUrl(url + "?token=private#fragment"), url);
  const work = chapterWork(url, "");
  assert.equal(nextChapter(url, work, next), next);
  assert.equal(nextChapter(url, work, "https://borntobenovel.com/novel/other/chapters/ch-2"), "");
  assert.equal(nextChapter(url, work, "https://konkon.ink/read/chapter/7/text"), "");
  assert.equal(nextChapter(url, work, url), "");
});

test("reading keeps only chapter-specific anchors and allows exact reader hosts", () => {
  const page = "https://forums.spacebattles.com/threads/book.123/page-2";
  const post = page + "#post-456";
  assert.equal(chapterUrl(page + "?secret=1#post-456"), post);
  assert.equal(chapterUrl(page + "#post-456-secret"), "");
  assert.ok(allowRequest(siteForUrl(post), post, { method: "GET", url: page }, "document"));
  assert.equal(nextChapter(post, "123", page + "#post-457"), page + "#post-457");
  const mobile = "https://m.webnovel.com/book/demo_123/first_456";
  assert.equal(chapterUrl(mobile + "?pageIndex=1#fragment"), mobile);
  assert.equal(chapterUrl(mobile.replace("m.", "other.")), "");
  assert.equal(chapterUrl("https://archiveofourown.org/works/123"), "https://archiveofourown.org/works/123");
});

test("the renderer limits document, asset and API requests to each adapter", () => {
  const konkon = "https://konkon.ink/read/chapter/234/first";
  const api = "https://api-k.konkon.ink/book";
  const allows = (chapter, target, type, method = "GET") =>
    allowRequest(siteForUrl(chapter), chapter, { url: target, method }, type);
  assert.ok(allows(url, url, "document"));
  assert.ok(!allows(url, next, "document"));
  assert.ok(allows(url, home + "/app.js", "script"));
  assert.ok(!allows(url, home + "/image", "image"));
  assert.ok(!allows(url, "https://borntobenovel.com.other.test/app.js", "script"));
  assert.ok(!allows(url, "https://localhost/admin", "fetch"));
  assert.ok(allows(konkon, api, "fetch"));
  assert.ok(!allows(konkon, api, "fetch", "POST"));
  assert.ok(!allows(url, api, "fetch"));
});

test("the API rejects unbounded worker responses before parsing chapter content", async (t) => {
  const body = JSON.stringify(prose());
  const request = async (length) => {
    const headers = length ? { "content-length": length } : {};
    const response = new Response(body, { headers });
    t.mock.method(globalThis, "fetch", async () => response, { times: 1 });
    return requestChapter(url);
  };
  assert.deepEqual(await request(Buffer.byteLength(body)), prose());
  assert.equal(await request(null), null);
  assert.equal(await request(2_000_000), null);
});

test("pagination preserves paragraphs, including a long word with supplementary characters", () => {
  const text = ["a".repeat(779) + "📚".repeat(40), "Two words", "end"];
  const pages = paginate(text);
  assert.equal(pages.length, 2);
  assert.equal(pages[0][0].endsWith("📚"), true);
  assert.equal(pages.flat().join(""), text.join(""));
  assert.deepEqual(paginate(["alpha ".repeat(200).trim()]).flat().join(" "), "alpha ".repeat(200).trim());
});

function library(link = url, { state, add } = fixtureLibrary()) {
  add("book", { novelHomeUrl: home, event: { id: "start", url: link, label: "Chapter 1" } });
  return state;
}

test("saved text chapters use Read while original-only and incompatible sites keep their actions", () => {
  for (const { novels } of SITE_LAYOUT_FIXTURES) {
    for (const { url: link } of novels) {
      const { id } = siteForUrl(link);
      const excluded = ["chikari", "wtrlab", "webtoons", "royalroad", "webnovel", "scribblehub"].includes(id);
      const state = library(link);
      const model = browse(state, { book: "book" });
      const session = { readerEnabled: true, csrf: "token" };
      for (const html of [shelf(model, session), details(model, session, { state }, {})]) {
        assert.equal(html.includes(">Read</button>"), !excluded, link);
        assert.equal(html.includes("Visit site ↗"), !["chikari", "wtrlab", "konkon", "borntobenovel"].includes(id), link);
        if (excluded) assert.doesNotMatch(html, /action="\/kindle\/read/, link);
      }
    }
  }
});

test("a browser-only Royal Road bookmark cannot be submitted directly to the reader", async (t) => {
  const chapter = "https://www.royalroad.com/fiction/123/test/chapter/456/arrival";
  const { post } = setup(t, async () => assert.fail("unexpected render"), snapshot(library(chapter)));
  assert.equal((await post({ book: "book" })).statusCode, 400);
});

test("the two reader-only sites never send Kindle users to an unusable original", () => {
  for (const link of [url, "https://konkon.ink/read/chapter/234/first"]) {
    const state = library(link);
    const model = browse(state, { book: "book" });
    assert.doesNotMatch(shelf(model, {}), /\/kindle\/read/);
    const session = { readerEnabled: true, csrf: "token" };
    for (const html of [shelf(model, session), details(model, session, { state }, {})]) {
      assert.doesNotMatch(html, /href="https:|Unavailable on Kindle/);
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
      assert.match(html, />Unavailable on Kindle</);
      assert.doesNotMatch(html, />Read<\/button>|Continue reading|href="https:|action="\/kindle\/read/);
    }
    assert.ok(detail.includes('value="' + link + '"'));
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
  registerReader(app, {}, database, render);
  const post = (payload, headers) => app.inject({ method: "POST", url: "/kindle/read", payload, headers });
  return { post, device };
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
  assert.doesNotMatch(JSON.stringify(device), /Water|Once upon|alert/);
});

test("missing books cannot turn Read into an arbitrary URL fetch", async (t) => {
  const { post } = setup(t, async () => assert.fail("unexpected render"));
  assert.equal((await post({ book: "missing", url })).statusCode, 404);
});

test("navigation tokens belong to a single session and are replaced on reopening", async (t) => {
  const { post } = setup(t, async () => prose());
  const id = await openChapter(post);
  assert.equal((await post({ next: id }, { other: "1" })).statusCode, 409);
  assert.notEqual(await openChapter(post), id);
  assert.equal((await post({ next: id })).statusCode, 409);
});

for (const [name, values] of [
  ["unavailable", null], ["single access panel", ["x".repeat(1000)]], ["too short", ["a", "b", "c"]],
  ["locked", ["Unlock this chapter", ...paragraphs]], ["unbounded", ["x".repeat(150001), "a", "b"]],
  ["unexpected markup object", [{}, ...paragraphs]]
]) {
  test("reader declines " + name, async (t) => {
    const { post } = setup(t, async () => ({ ...prose(), paragraphs: values }));
    assert.equal((await post({ book: "book" })).statusCode, 422);
  });
}

databaseTest("failed and duplicate advances do not write, a successful retry writes exactly one checkpoint", async (pool, t) => {
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ('alice', $1)", [library()]);
  let attempts = 0;
  const { post } = setup(t, async (link) => {
    if (link === url) return prose();
    if (link !== next) return null;
    if (++attempts === 1) throw new Error("timeout");
    return { ...prose(), label: "Chapter 2", next: "" };
  }, pool);
  const id = await openChapter(post);
  assert.equal((await post({ next: "forged" })).statusCode, 409);
  assert.equal((await post({ next: id })).statusCode, 422);
  assert.equal((await pool.query("SELECT * FROM sync_mutations")).rowCount, 0);
  const moved = await post({ next: id, size: "large", url: "https://other.test/1" });
  assert.equal(moved.statusCode, 200);
  assert.match(moved.body, /Chapter 2/);
  assert.match(moved.body, /value="large" checked/);
  assert.doesNotMatch(moved.body, /name="next"/);
  assert.match(moved.body, /Book details/);
  assert.equal((await post({ next: id })).statusCode, 409);
  const { rows: [row] } = await pool.query("SELECT state FROM sync_states WHERE subject='alice'");
  assert.equal(browse(row.state, { book: "book" }).book.continueFrom.lastReadChapterUrl, next);
  const log = await pool.query("SELECT mutation FROM sync_mutations");
  assert.deepEqual(log.rows.map(({ mutation }) => [mutation.type, mutation.payload.event.url]),
    [["checkpoint.record", next]]);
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

databaseTest("a bookmark moved by another device cancels Next before requesting another chapter", async (pool, t) => {
  const calls = [];
  const fixture = fixtureLibrary();
  const state = library(url, fixture);
  await pool.query("INSERT INTO sync_states(subject, state) VALUES ('alice', $1)", [state]);
  const { post } = setup(t, async (link) => { calls.push(link); return prose(); }, pool);
  const id = await openChapter(post);
  fixture.add("book", { event: { id: "moved", url: home + "/chapters/ch-3", label: "Chapter 3" } }, "checkpoint.record");
  await pool.query("UPDATE sync_states SET state = $1, sequence = sequence + 1 WHERE subject='alice'", [state]);
  assert.equal((await post({ next: id })).statusCode, 409);
  assert.deepEqual(calls, [url]);
  assert.equal((await pool.query("SELECT * FROM sync_mutations")).rowCount, 0);
});

test("a public creator post opens without treating the next post as part of the same book", async (t) => {
  const postUrl = "https://www.patreon.com/posts/first-123";
  const { post } = setup(t, async () => ({
    ...prose(), home: postUrl, next: "https://www.patreon.com/posts/second-456"
  }), snapshot(library(postUrl)));
  const result = await post({ book: "book" });
  assert.equal(result.statusCode, 200);
  assert.match(result.body, /Once upon a time/);
  assert.doesNotMatch(result.body, /Next chapter &amp; save/);
});

test("a failed load offers the original saved chapter without sending its query to the worker", async (t) => {
  const chapter = "https://wanderinginn.com/2017/03/03/rw1-00/";
  const saved = chapter + "?page=2&mode=dark";
  const calls = [];
  const { post } = setup(t, async link => { calls.push(link); return null; }, snapshot(library(saved)));
  const result = await post({ book: "book", url: "https://other.test/1" });
  assert.equal(result.statusCode, 422);
  assert.deepEqual(calls, [chapter]);
  assert.ok(result.body.includes(`href="${chapter}?page=2&amp;mode=dark">Visit site ↗`));
  assert.doesNotMatch(result.body, /other\.test/);
});
