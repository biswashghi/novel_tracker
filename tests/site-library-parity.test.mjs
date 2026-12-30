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

for (const site of SITES) {
  test(site.id + " keeps the reader fixture's chapter across library surfaces", async () => {
    const { home, path, prefix = "", post, index = home } = (await import(`./sites/${site.id}/reader.js`)).default;
    const origin = "https://" + prefix + site.hosts[0];
    const url = origin + path.replaceAll("{n}", "1");
    assert.equal(siteForUrl(url), site);
    assert.equal(normalizeUrl(url.includes("#") ? url : url + "#paragraph"), url);
    const { state, add } = fixtureLibrary();
    add("first", { novelHomeUrl: post ? url : origin + home, event: { id: "start", url, label: "Chapter 1" } });
    const [widget] = continueReading(materializeNovels(state));
    const model = browse(state, {});
    assert.equal(widget.url, url);
    const link = 'href="' + url.replaceAll("&", "&amp;") + '"';
    const canOpen = site.kindleCompatible !== false;
    const list = shelf(model, {});
    assert.equal(list.includes(link), canOpen);
    assert.equal(list.includes("Not compatible"), !canOpen);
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
      event: { id: "index", url: origin + index, label: "Index" }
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
    // History remains accessible even when the Kindle cannot open the reader.
    assert.equal(html.includes(link + ">Open saved page"), canOpen);
    assert.equal(html.includes("Not compatible"), !canOpen);
    assert.ok(html.includes('name="url" required maxlength="2048" value="' + url.replaceAll("&", "&amp;") + '"'));
  });
  if (!site.newChapters) continue;
  test(site.id + " uses identical public metadata for Kindle and widget counts", async () => {
    const source = site.newChapters;
    const { home, prefix = "", path } = (await import(`./sites/${site.id}/reader.js`)).default;
    const origin = "https://" + prefix + site.hosts[0];
    const novelHomeUrl = origin + home;
    const id = source.workId({ novelHomeUrl, lastReadChapterUrl: origin + path.replaceAll("{n}", "1") });
    const body = (await import(`./sites/${site.id}/source.js`)).default;
    const chapters = source.parse(body, source.publicUrl(id));
    assert.ok(chapters.length);
    // Latest-only public feeds need a separate reader bookmark.
    const first = chapters.length > 1 ? chapters[0] : {
      url: origin + path.replaceAll("{n}", "1"), label: "Chapter 1"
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
