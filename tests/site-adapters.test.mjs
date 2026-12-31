import { readerFixture } from "./sites/reader-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { isAutoTrackedUrl, SITES, siteForUrl } from "../src/sites/index.js";
import { defineSite } from "../src/sites/defaults.js";
import { classifyPage, sameSiteWork } from "../src/sites/identity.js";
import { parseChapterOrdinal } from "../src/lib/chapter-ordinal.js";
import { checkNewChapters, newChapters } from "../src/lib/new-chapters.js";
import { discover, refreshDelay } from "../server/chapter-worker.js";
import { validBatch } from "../server/chapter-catalog.js";
import { matchesNovel } from "../src/lib/novel-matching.js";
import { createRoot, extractPageMetadataFromRoot } from "./sites/parser-harness.js";

for (const site of SITES) {
  const { origin, chapter, indexUrl, homeUrl, singleWork, post, createNovel } = await readerFixture(site);
  const novel = { ...createNovel(1), id: "test", lastReadOrdinal: { chapter: 1 } };

  test(`${site.name} identifies the work, chapter and reader independently`, async () => {
    assert.equal(siteForUrl(chapter(1)), site);
    assert.equal(siteForUrl(origin + ".example.org"), null);
    assert.equal(siteForUrl("https://mobile." + site.hosts[0]), site.subdomains === false ? null : site);
    const { parser } = globalThis.NovelTrackerPageMetadata.parserFor(new URL(chapter(1)));
    assert.ok(parser.reader);
    assert.ok(site.identity.chapter(chapter(1)));
    assert.notEqual(site.identity.chapter(chapter(1)), site.identity.chapter(chapter(2)));
    assert.equal(site.identity.chapter(indexUrl), "");
    const tracked = new URL(chapter(2));
    tracked.searchParams.set("tracking", "1");
    if (!tracked.hash) tracked.hash = "p";
    assert.equal(site.identity.chapter(tracked.href), site.identity.chapter(chapter(2)));
    const other = { ...novel, lastReadChapterUrl: chapter(2), novelHomeUrl: post ? chapter(2) : homeUrl + "?tab=1" };
    assert.equal(sameSiteWork(novel, other), post ? null : true);
    if (singleWork) {
      assert.equal(matchesNovel(novel, { ...other, title: "Different chapter title" }), true);
    }
    const layouts = (await import(`./sites/${site.id}/live.js`)).default;
    for (const sample of layouts.flatMap((layout) => layout.novels)) {
      assert.equal(siteForUrl(sample.url), site);
      assert.ok(site.identity.chapter(sample.url), sample.url);
    }
  });

  test(`${site.name} protects bookmarks on navigation and access challenges`, () => {
    const base = homeUrl.replace(/\/$|\.html$/, "");
    for (const route of ["reviews", "comments", "catalog", "author", "login", "reviews/123"]) {
      const url = base + "/" + route;
      const metadata = extractPageMetadataFromRoot(createRoot({ title: "Book 2 - Chapter 15" }), url);
      assert.notEqual(classifyPage(metadata), "chapter", url);
    }
    for (const title of ["Sign in", "Just a moment...", "Access denied", "Chapter unavailable"]) {
      const metadata = extractPageMetadataFromRoot(createRoot({ title }), chapter(2));
      assert.equal(metadata.isChapterPage, false, title);
    }
  });

  test(`${site.name} enforces its backend policy and public source contract`, async () => {
    const { backend, newChapters: source } = site;
    const requests = [];
    if (!backend.enabled) {
      assert.ok(backend.reason);
      assert.equal(source, undefined);
      assert.equal(validBatch({ works: [{ site: site.id, id: "123" }] }), false);
      const record = (url) => requests.push(url);
      await checkNewChapters({ novels: [novel], fetchImpl: record, lookup: record });
      await discover({ site: site.id, work_id: "123" }, record);
      assert.deepEqual(requests, []);
      return;
    }
    const body = (await import(`./sites/${site.id}/source.js`)).default;
    const id = source.workId(novel);
    assert.ok(id);
    assert.equal(id, site.identity.work(novel.novelHomeUrl));
    const fetchImpl = async (url, options) => {
      requests.push({ url, options });
      return options.headers["if-none-match"] === "stored"
        ? new Response(null, { status: 304 })
        : new Response(body, { headers: { etag: "stored" } });
    };
    const row = { site: site.id, work_id: id };
    const { data, etag, outcome } = await discover(row, fetchImpl);
    assert.equal(outcome, "ok");
    const refreshed = await discover({ ...row, etag, snapshot: data }, fetchImpl);
    assert.equal(refreshed.outcome, backend.conditional ? "unchanged" : "ok");
    const cache = await checkNewChapters({ novels: [novel], fetchImpl, lookup: async () => { throw new Error("offline"); } });
    assert.equal(requests.length, 3);
    for (const { url, options } of requests) {
      assert.equal(url, source.publicUrl(id));
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal);
    }
    assert.equal(requests[1].options.headers["if-none-match"], backend.conditional ? "stored" : undefined);
    assert.deepEqual(cache.novels.test.recent, refreshed.data.recent);
    assert.equal(newChapters(novel, cache.novels.test).count, 1);
    assert.equal(newChapters({ ...novel, lastReadChapterUrl: chapter(2) }, cache.novels.test), null);
    let direct = 0;
    const lookup = () => ({ results: [{ site: site.id, id, ageMs: 86400000, lifetimeMs: 86400000, ...data }] });
    await checkNewChapters({ novels: [novel], lookup, fetchImpl: () => { direct++; return new Response(body); } });
    assert.equal(direct, 1, "expired snapshots fall back to the public source");
    const now = Date.now();
    const recent = [2, 1].map((n) => ({ publishedAt: new Date(now - n * 3600000).toISOString() }));
    assert.equal(refreshDelay({ recent }, now, backend), backend.minimumMinutes * 60000);
  });
}

test("policy limits cannot be bypassed by a site definition", () => {
  for (const policy of [{ spacingSeconds: 0 }, { timeoutSeconds: 26 }, { minimumMinutes: 59 }, { conditional: "yes" }]) {
    assert.throws(() => defineSite({ newChapters: {}, policy }), /Invalid chapter source policy/);
  }
  assert.throws(() => defineSite({}), /reason/);
});

test("site-specific ordinals never change the generic fallback", () => {
  assert.deepEqual(parseChapterOrdinal("CH_14.35 (565)", "https://www.royalroad.com/fiction/chapter/123"), { chapter: 14, part: 35 });
  assert.equal(parseChapterOrdinal("CH_14.35 (565)", "https://example.org/"), null);
  assert.equal(parseChapterOrdinal("Chapter 2470326", "https://www.scribblehub.com/read/2-book/chapter/2470326/"), null);
  assert.deepEqual(parseChapterOrdinal("Chapter 4", "https://shintranslations.com/chapter/tng-vol-22-chapter-4-part-2/"),
    { chapter: 4, volume: 22, part: 2 });
});

test("only https pages of supported sites count as followed automatically", () => {
  assert.equal(isAutoTrackedUrl("https://www.royalroad.com/fiction/1/x/chapter/2"), true);
  assert.equal(isAutoTrackedUrl("http://www.royalroad.com/fiction/1/x/chapter/2"), false);
  assert.equal(isAutoTrackedUrl("https://some-translator.blogspot.com/chapter-2"), false);
  assert.equal(isAutoTrackedUrl("not a url"), false);
});
