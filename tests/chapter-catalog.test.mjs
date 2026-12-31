import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { databaseTest } from "./fixtures/database.js";
import { discover, refreshDelay, refreshOne } from "../server/chapter-worker.js";
import { catalogConfig, lookupWorks, registerCatalog, validBatch } from "../server/chapter-catalog.js";
import { API_ROUTES } from "../src/lib/api-version.js";
import { checkNewChapters, newChapters } from "../src/lib/new-chapters.js";
import { MAX_AGE_MS } from "../src/lib/chapter-catalog.js";
import { SITES } from "../src/sites/index.js";

const work = { site: "readnovelfull", id: "test-book" };
const novel = {
  id: "private", novelHomeUrl: "https://readnovelfull.com/test-book.html",
  lastReadChapterUrl: "https://readnovelfull.com/test-book/chapter-1.html",
  lastReadOrdinal: { chapter: 1 }, chapterHistory: [{ url: "private" }]
};
const html = '<a href="/test-book/chapter-1.html">Read now</a><div class="l-chapter"><div>Latest chapter</div><a href="/test-book/chapter-3.html" title="Chapter 3">Chapter 3</a></div>';
const row = { site: work.site, work_id: work.id };
const response = () => new Response(html, { headers: { etag: "tag" } });

test("catalog inputs accept only supported identifiers and no private fields", async () => {
  assert.ok(validBatch({ works: [work] }));
  for (const site of SITES.filter((item) => item.newChapters)) {
    const [layout] = (await import(`./sites/${site.id}/live.js`)).default;
    const workId = site.newChapters.workId(layout.novels[0]);
    assert.ok(validBatch({ works: [{ site: site.id, id: workId }] }), site.name);
    for (const id of ["", "../private", "https://example.org", "x?q=1", null, 123, "a".repeat(161)]) {
      assert.equal(validBatch({ works: [{ site: site.id, id }] }), false);
    }
  }
  const app = Fastify();
  registerCatalog(app, null, []);
  const post = (payload) => app.inject({ method: "POST", url: API_ROUTES.chapterCatalog, payload });
  for (const body of [{}, { works: [] }, { works: [null] }, { works: [novel] }, { works: [{ ...work, history: [] }] },
    { works: [work], token: "x" }, { works: Array(13).fill(work) }, { works: [{ ...work, site: "unknown" }] }]) {
    assert.equal((await post(body)).statusCode, 400);
  }
  assert.deepEqual((await post({ works: [work] })).json(), { results: [] });
  await app.close();
});

test("shared results skip direct requests and only public IDs leave the device", async () => {
  const { data } = await discover(row, response);
  let requests = 0;
  const cache = await checkNewChapters({
    novels: [novel, { ...novel, status: "completed", id: "done" }], fetchImpl: () => requests++,
    lookup: async (works) => {
      assert.deepEqual(works, [work]);
      return { results: [{ ...work, ...data, ageMs: 100 }] };
    }
  });
  assert.equal(requests, 0);
  assert.equal(newChapters(novel, cache.novels.private).count, 2);
  assert.equal(cache.novels.private.latest.url, "https://readnovelfull.com/test-book/chapter-3.html");
});

for (const [reason, lookup] of [
  ["a cache miss", () => ({ results: [] })],
  ["an older server", () => { throw new Error("404"); }],
  ["an expired result", data => ({ results: [{ ...work, ...data, ageMs: MAX_AGE_MS }] })],
  ["an unsafe link", data => ({ results: [{
    ...work, ...data, ageMs: 0, recent: [{ ...data.recent[0], url: "https://other.test/test-book/chapter-3.html" }]
  }] })]
]) {
  test("public fallback after " + reason + " retains the last good result on retry", async () => {
    const { data } = await discover(row, response);
    const now = Date.UTC(2026, 0, 1);
    let calls = 0;
    const cache = await checkNewChapters({
      novels: [novel], now, lookup: async () => lookup(data),
      fetchImpl: () => { calls++; return response(); }
    });
    assert.equal(calls, 1);
    assert.equal(cache.novels.private.latest.label, "Chapter 3");
    const retry = now + MAX_AGE_MS;
    const next = await checkNewChapters({ novels: [novel], cache, now: retry, fetchImpl: () => new Response("challenge") });
    assert.deepEqual(next.novels.private.latest, cache.novels.private.latest);
    assert.ok(next.novels.private.retryAt > retry);
  });
}

test("latest release retains parts and volume changes without guessing counts", async () => {
  const book = { ...novel, novelHomeUrl: "https://lightnovelstranslations.com/novel/test-book/" };
  const link = book.novelHomeUrl + "volume-6-chapter-4-part-2/";
  const body = `<div class="latest_release_chapter"><p><strong>Latest release: <a href="${link}">Volume 6 Chapter 4 Part 2</a></strong></p></div>`;
  const cache = await checkNewChapters({ novels: [book], fetchImpl: () => new Response(body) });
  for (const lastReadOrdinal of [{ volume: 5, chapter: 10 }, { volume: 6, chapter: 4, part: 1 }]) {
    assert.equal(newChapters({ ...book, lastReadOrdinal }, cache.novels.private).count, null);
  }
  assert.equal(newChapters({ ...book, lastReadChapterUrl: link }, cache.novels.private), null);
});

test("a malformed numeric entity cannot poison a chapter label stored by the worker", async () => {
  const body = html.replace(">Chapter 3</a>", ">Chapter 3 &#0; &#xD83D; &#128218;</a>");
  const { data } = await discover(row, () => new Response(body));
  assert.equal(data.recent.at(-1).label, "Chapter 3 � � 📚");
});

test("a stale incompatible snapshot is replaced with an unconditional fetch", async () => {
  const previous = { ...row, etag: "old", modified: "yesterday", snapshot: { keys: [], recent: [] } };
  const result = await discover(previous, (_, { headers }) =>
    headers["if-none-match"] || headers["if-modified-since"] ? new Response(null, { status: 304 }) : response());
  assert.equal(result.outcome, "ok");
  assert.equal(result.data.recent.at(-1).label, "Chapter 3");
});

test("worker uses the expected public request policy and revalidates via ETag", async () => {
  const first = await discover(row, (url, options) => {
    assert.equal(url, novel.novelHomeUrl);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    return response();
  });
  assert.equal(first.outcome, "ok");
  const cached = await discover({ ...row, etag: first.etag, snapshot: first.data }, (_, { headers }) => {
    assert.equal(headers["if-none-match"], "tag");
    return new Response(null, { status: 304 });
  });
  assert.equal(cached.outcome, "unchanged");
});

for (const [reason, fetchImpl, outcome, retryMs] of [
  ["invalid text in a release label", () => new Response(html.replace(">Chapter 3</a>", ">Chapter\u00003</a>")), "layout"],
  ["oversized response", () => new Response("x".repeat(2100000)), "layout"],
  ["wrong work", () => new Response(html.replace("/test-book/chapter-3", "/other/chapter-3")), "layout"],
  ["connection failure", () => { throw new Error("offline"); }, "network"],
  ["missing page", () => new Response("", { status: 404 }), "gone"],
  ["rate limit", () => new Response("", { status: 429, headers: { "retry-after": "1800" } }), "blocked", 1800000]
]) {
  test("chapter worker handles " + reason, async () => {
    const result = await discover(row, fetchImpl);
    assert.equal(result.outcome, outcome);
    if (retryMs !== undefined) assert.equal(result.retryMs, retryMs);
  });
}

for (const [ages, hours] of [[[6, 1], 1], [[24, 1], 3], [[100], 6], [[800], 24], [[2200], 168]]) {
  test("publication ages " + ages.join(", ") + " hours schedule a check in " + hours + " hours", () => {
    const hour = 3600000;
    const now = Date.UTC(2026, 0, 1);
    const recent = ages.map(age => ({ publishedAt: new Date(now - age * hour).toISOString() }));
    assert.equal(refreshDelay({ recent }, now), hours * hour);
  });
}

databaseTest("PostgreSQL deduplicates demand, coordinates workers, backs off and expires entries", async (pool) => {
  await Promise.all([lookupWorks(pool, [work, work]), lookupWorks(pool, [work])]);
  assert.equal((await pool.query("SELECT * FROM chapter_catalog")).rowCount, 1);
  let calls = 0;
  const refresh = () => refreshOne(pool, [work.site], async () => { calls++; return response(); });
  await Promise.all([refresh(), refresh()]);
  assert.equal(calls, 1);
  const app = Fastify();
  registerCatalog(app, pool, [work.site]);
  const lookup = async (works) => {
    const reply = await app.inject({ method: "POST", url: API_ROUTES.chapterCatalog, payload: { works } });
    return reply.json();
  };
  const cache = await checkNewChapters({ novels: [novel], lookup, fetchImpl: () => calls++ });
  assert.equal(cache.novels.private.latest.label, "Chapter 3");
  assert.equal(calls, 1);
  await pool.query("UPDATE chapter_catalog SET verified_at=now()-interval '2 days', due_at=now()+interval '5 days'");
  assert.deepEqual(await lookupWorks(pool, [work]), [], "legacy clients keep six-hour freshness");
  const adaptive = await app.inject({ method: "POST", url: API_ROUTES.chapterCatalog + "?adaptive=1", payload: { works: [work] } });
  const scheduled = adaptive.json();
  assert.equal(scheduled.results[0].lifetimeMs, 7 * 86400000);
  await checkNewChapters({ novels: [novel], lookup: () => scheduled, fetchImpl: () => calls++ });
  assert.equal(calls, 1);
  await lookupWorks(pool, [{ ...work, id: "second" }], { capacity: 1 });
  assert.equal((await pool.query("SELECT * FROM chapter_catalog")).rowCount, 1);
  await pool.query("UPDATE chapter_catalog SET verified_at=now()");
  await app.close();
  const limits = await pool.query("SELECT extract(epoch FROM retry_at - now()) AS seconds FROM chapter_site_limits");
  assert.ok(Number(limits.rows[0].seconds) > 50 && Number(limits.rows[0].seconds) <= 60);
  await pool.query("UPDATE chapter_catalog SET due_at=now()");
  await refresh();
  assert.equal(calls, 1);
  await pool.query("UPDATE chapter_site_limits SET retry_at=now()");
  await refreshOne(pool, [work.site], () => new Response("challenge"));
  assert.equal((await lookupWorks(pool, [work]))[0].recent[0].label, "Chapter 3");
  assert.equal((await pool.query("SELECT failures FROM chapter_site_limits")).rows[0].failures, 0);
  assert.equal((await pool.query("SELECT * FROM chapter_catalog WHERE due_at >= now()+interval '14 minutes'")).rowCount, 1);
  await pool.query("UPDATE chapter_catalog SET due_at=now()");
  await pool.query("UPDATE chapter_site_limits SET retry_at=now()");
  await refreshOne(pool, [work.site], () => new Response("", { status: 429 }));
  assert.equal((await pool.query("SELECT * FROM chapter_site_limits WHERE retry_at >= now()+interval '14 minutes'")).rowCount, 1);
  await pool.query("UPDATE chapter_catalog SET verified_at=now()-interval '7 hours'");
  assert.deepEqual(await lookupWorks(pool, [work]), []);
  await pool.query("UPDATE chapter_catalog SET due_at=now(), expires_at=now()-interval '1 hour'");
  await pool.query("UPDATE chapter_site_limits SET retry_at=now()");
  await refresh();
  assert.equal(calls, 1);
});

test("a same-host chapter for another work cannot enter a shared result", async () => {
  const foreign = html.replace("/test-book/chapter-3", "/other-book/chapter-3");
  assert.equal((await discover(row, () => new Response(foreign))).outcome, "layout");
  const { data } = await discover(row, response);
  const wrong = { ...work, ageMs: 0, keys: ["/other-book/chapter-3.html"], recent: [{
    ...data.recent[0], key: "/other-book/chapter-3.html", url: "https://readnovelfull.com/other-book/chapter-3.html"
  }] };
  const cache = await checkNewChapters({ novels: [novel], lookup: () => ({ results: [wrong] }), fetchImpl: response });
  assert.equal(cache.novels.private.latest.url, "https://readnovelfull.com/test-book/chapter-3.html");
});

test("an empty latest container cannot capture the following read-first link", async () => {
  for (const [site, marker, url] of [
    ["readnovelfull", "l-chapter", "/test-book/chapter-1.html"],
    ["lightnovelstranslations", "latest_release_chapter", "/novel/test-book/chapter-1/"]
  ]) {
    const body = `<div class="${marker}"></div><section><a href="${url}">Read first</a></section>`;
    assert.equal((await discover({ site, work_id: "test-book" }, () => new Response(body))).outcome, "layout");
  }
});

test("catalog configuration rejects unsupported sources and invalid capacity", () => {
  assert.deepEqual(catalogConfig({}), { sites: [], capacity: 5000 });
  assert.throws(() => catalogConfig({ CHAPTER_CATALOG_SITES: "patreon" }), /Unsupported/);
  assert.throws(() => catalogConfig({ CHAPTER_CATALOG_CAPACITY: "-10" }), /CAPACITY/);
});

test("an oversized device response delays only that work and preserves its last result", async () => {
  const other = { ...novel, id: "other", novelHomeUrl: "https://readnovelfull.com/second.html" };
  const cache = await checkNewChapters({ novels: [novel], fetchImpl: response });
  const now = Date.now() + MAX_AGE_MS;
  const next = await checkNewChapters({
    novels: [novel, other], cache, now, wait: async () => {},
    fetchImpl: (url) => url.includes("second")
      ? new Response(html.replaceAll("test-book", "second"))
      : new Response(html + "x".repeat(2100000))
  });
  assert.equal(next.novels.private.retryAt, now + 900000);
  assert.deepEqual(next.novels.private.latest, cache.novels.private.latest);
  assert.equal(next.novels.other.latest.url, "https://readnovelfull.com/second/chapter-3.html");
  assert.deepEqual(next.hosts["readnovelfull.com"], {});
});
