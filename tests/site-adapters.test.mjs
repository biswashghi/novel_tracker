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
import { matchesNovelIdentity } from "../src/lib/sync-core.js";

for (const site of SITES) {
  const { home, path, otherWork, singleWork, prefix = "", post, index = home } = (await import(`./sites/${site.id}/reader.js`)).default;
  const origin = "https://" + prefix + site.hosts[0];
  const chapter = (n) => origin + path.replaceAll("{n}", n);
  const novel = { id: "test", title: "Test Book", sourceSite: site.hosts[0], lastReadOrdinal: { chapter: 1 },
    novelHomeUrl: post ? chapter(1) : origin + home, lastReadChapterUrl: chapter(1) };

  test(`${site.name} identifies the work, chapter and reader independently`, async () => {
    assert.equal(siteForUrl(chapter(1)), site);
    assert.equal(siteForUrl(origin + ".example.org"), null);
    assert.equal(siteForUrl("https://mobile." + site.hosts[0]), site.subdomains === false ? null : site);
    const { parser } = globalThis.NovelTrackerPageMetadata.parserFor(new URL(chapter(1)));
    assert.ok(parser.reader);
    assert.ok(site.identity.chapter(chapter(1)));
    assert.notEqual(site.identity.chapter(chapter(1)), site.identity.chapter(chapter(2)));
    assert.equal(site.identity.chapter(origin + index), "");
    const tracked = new URL(chapter(2));
    tracked.searchParams.set("tracking", "1");
    if (!tracked.hash) tracked.hash = "p";
    assert.equal(site.identity.chapter(tracked.href), site.identity.chapter(chapter(2)));
    const other = { ...novel, lastReadChapterUrl: chapter(2), novelHomeUrl: post ? chapter(2) : origin + home + "?tab=1" };
    assert.equal(sameSiteWork(novel, other), post ? null : true);
    if (singleWork) {
      assert.equal(matchesNovel(novel, { ...other, title: "Different chapter title" }), true);
    } else if (!post) {
      const different = otherWork || ((value) => value.replace("test-book", "another-title").replace(/\d+/g, "888"));
      assert.equal(matchesNovel(novel, { ...novel, novelHomeUrl: different(novel.novelHomeUrl),
        lastReadChapterUrl: different(chapter(1)) }), false);
    }
    const layouts = (await import(`./sites/${site.id}/live.js`)).default;
    for (const sample of layouts.flatMap((layout) => layout.novels)) {
      assert.equal(siteForUrl(sample.url), site);
      assert.ok(site.identity.chapter(sample.url), sample.url);
    }
  });

  test(`${site.name} protects bookmarks on navigation and access challenges`, () => {
    const base = origin + home.replace(/\/$|\.html$/, "");
    for (const route of ["reviews", "comments", "catalog", "author", "login", "reviews/123"]) {
      const url = base + "/" + route;
      const metadata = extractPageMetadataFromRoot(createRoot({ title: "Book 2 - Chapter 15" }), url);
      assert.notEqual(classifyPage(metadata), "chapter", url);
    }
    for (const title of ["Sign in", "Just a moment...", "Access denied", "Chapter unavailable"]) {
      const metadata = extractPageMetadataFromRoot(createRoot({ title }), chapter(2));
      assert.equal(metadata.isChapterPage, false, title);
    }
    const legacy = { ...novel, novelHomeUrl: chapter(1) };
    assert.equal(matchesNovel(legacy, novel), true);
    assert.equal(matchesNovelIdentity(legacy, novel), true);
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
      return new Response(body);
    };
    const { outcome, data } = await discover({ site: site.id, work_id: id, etag: "stored" }, fetchImpl);
    assert.equal(outcome, "ok");
    const cache = await checkNewChapters({ novels: [novel], fetchImpl, lookup: async () => { throw new Error("offline"); } });
    assert.equal(requests.length, 2);
    for (const { url, options } of requests) {
      assert.equal(url, source.publicUrl(id));
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal);
    }
    assert.equal(requests[0].options.headers["if-none-match"], backend.conditional ? "stored" : undefined);
    assert.deepEqual(cache.novels.test.recent, data.recent);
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
