import { SITE_LAYOUT_FIXTURES } from "./e2e/live/site-layouts.fixtures.js";
import { readerFixture } from "./sites/reader-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { SITES, siteForUrl } from "../src/sites/index.js";
import { continueReading } from "../src/lib/continue-reading.js";
import { buildLibraryView } from "../src/lib/library-view.js";
import { normalizeUrl } from "../src/lib/novel-matching.js";
import { materializeNovels } from "../src/lib/sync-core.js";
import { snapshot } from "../src/lib/chapter-catalog.js";
import { addChapterCounts, browse } from "../server/kindle/library.js";
import { details, shelf } from "../server/kindle/views.js";
import { fixtureLibrary } from "./fixtures/library-parity.js";

// Expected actions belong to the reviewed reader fixtures. Deriving them
// from production flags would hide a missing exclusion.
function checkReaderButtons(list, detail, url, expected) {
  const link = 'href="' + url.replaceAll("&", "&amp;") + '"';
  const reader = expected === "full" || expected === "reader";
  const browser = expected === "full" || expected === "browser";
  for (const html of [list, detail]) {
    assert.equal(html.includes(">Read</button>"), reader, url);
    assert.equal(html.includes('action="/kindle/read'), reader, url);
    assert.equal(html.includes(">Visit site ↗</a>"), browser, url);
    if (browser) assert.ok(html.includes(link + ">Visit site ↗</a>"), url);
    else assert.ok(!html.includes(link), url);
    assert.equal(html.includes("Unavailable on Kindle"), expected === "blocked", url);
    if (expected === "invalid") assert.match(html, /Link unavailable/, url);
  }
  if (!reader && !browser) assert.doesNotMatch(list, /Continue reading/);
  assert.match(list, /book=/);
  assert.match(detail, /Save bookmark/);
}

function checkDestination(url, sourceSite, expected, readerEnabled = false) {
  const { state, add } = fixtureLibrary();
  add("book", { sourceSite, event: { id: "start", url, label: "Chapter 1" } });
  const model = browse(state, { book: "book" });
  const session = { readerEnabled, csrf: "token" };
  checkReaderButtons(shelf(model, session), details(model, session, { state }, {}), url, expected);
}

for (const [url, sourceSite, expected] of [
  ["https://CHIKARI.moe/novels/book/2", "Other", "blocked"],
  ["https://chikari.moe.example.org/book", "Chikari", "browser"],
  ["https://other.chikari.moe/book", "Chikari", "browser"],
  ["https://secret@example.test/", "Other", "invalid"],
  ["javascript:alert(1)", "Chikari", "invalid"]
]) {
  test("Kindle honors the edited destination " + url, () => checkDestination(url, sourceSite, expected));
}

const samples = Map.groupBy(SITE_LAYOUT_FIXTURES.flatMap(layout => layout.novels), sample => siteForUrl(sample.url));
for (const site of SITES) {
  const { post, chapter, homeUrl, indexUrl, kindle = "full" } = await readerFixture(site);
  for (const { url } of samples.get(site)) {
    test("Kindle actions for " + url, () => checkDestination(url, site.name, kindle, true));
  }
  test(site.id + " keeps the reader fixture's chapter across library surfaces", async () => {
    const url = chapter(1);
    assert.equal(normalizeUrl(url.includes("#") ? url : url + "#paragraph"), url);
    const { state, add } = fixtureLibrary();
    add("first", { novelHomeUrl: post ? url : homeUrl, event: { id: "start", url, label: "Chapter 1" } });
    const [widget] = continueReading(materializeNovels(state));
    const model = browse(state, {});
    assert.equal(widget.url, url);
    const list = shelf(model, {});
    const expected = kindle === "full" || kindle === "browser" ? "browser" : "blocked";
    for (const host of site.hosts) {
      if (host !== new URL(url).hostname) checkDestination("https://" + host + "/book/1", "Saved source", expected);
    }
    assert.match(list, /Chapter 1/);
    await addChapterCounts({ query: assert.fail }, [], model.items);
    assert.equal(Object.hasOwn(model.items[0], "fresh"), false);
    if (!site.newChapters) {
      await addChapterCounts({ query: assert.fail }, [site.id], model.items);
      assert.equal(widget.fresh, "");
    }
    // A legacy index checkpoint must not replace the last real chapter.
    // Standalone posts are their own bookmarks and have no work index.
    if (!post) add("first", {
      event: { id: "index", url: indexUrl, label: "Index" }
    }, "checkpoint.record");
    add("primary", { event: undefined, title: "Linked title", novelHomeUrl: "https://example.test/book" });
    add("first", { aliasOf: "primary" }, "novel.patch");
    const linked = browse(state, { book: "primary" });
    assert.equal(linked.total, 1);
    assert.equal(linked.book.continueFrom.id, "first");
    const [recent] = continueReading(materializeNovels(state));
    assert.deepEqual([recent.id, recent.url, recent.chapter], ["primary", url, "Chapter 1"]);
    const html = details(linked, {}, { state, sequence: 3 }, {});
    assert.match(html, /name="id" value="primary".*name="action" value="status"/);
    assert.match(html, /name="id" value="first".*name="action" value="bookmark"/);
    checkReaderButtons(list, html, url, expected);
    // An incompatible reader still permits copying and editing the original bookmark.
    assert.ok(html.includes('name="url" required maxlength="2048" value="' + url.replaceAll("&", "&amp;") + '"'));
  });
  if (!site.newChapters) continue;
  test(site.id + " uses identical public metadata for Kindle and widget counts", async () => {
    const source = site.newChapters;
    const novelHomeUrl = homeUrl;
    const id = source.workId({ novelHomeUrl, lastReadChapterUrl: chapter(1) });
    const body = (await import(`./sites/${site.id}/source.js`)).default;
    const chapters = source.parse(body, source.publicUrl(id));
    assert.ok(chapters.length);
    // Latest-only public feeds need a separate reader bookmark.
    const first = chapters.length > 1 ? chapters[0] : {
      url: chapter(1), label: "Chapter 1"
    };
    const entry = snapshot(chapters);
    const { state, add } = fixtureLibrary();
    add("first", { novelHomeUrl, event: { ...first, id: "start" } });
    const checked = { first: { ...entry, latest: entry.recent.at(-1) } };
    const records = materializeNovels(state);
    const [item] = continueReading(records, checked);
    const [work] = buildLibraryView(records, checked).works;
    const { items } = browse(state, {});
    let reads = 0;
    await addChapterCounts({ query(sql, [sites, ids]) {
      reads++;
      assert.match(sql, /^SELECT/);
      assert.deepEqual(sites, [site.id]);
      assert.deepEqual(ids, [id]);
      return { rows: [{ site: site.id, work_id: id, snapshot: entry }] };
    } }, [site.id], items);
    assert.equal(reads, 1);
    // Each public fixture ends one chapter ahead of the reader fixture.
    assert.equal(item.fresh, "1 new");
    for (const result of [work.newChapters, items[0].fresh]) {
      assert.equal(result.count, 1);
      assert.equal(result.next.url, chapters.at(-1).url);
      assert.equal(result.latest.url, chapters.at(-1).url);
      assert.deepEqual(result.available.map((chapter) => chapter.url), [result.next.url]);
    }
  });
}
