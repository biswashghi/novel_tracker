import { chapters } from "../../../src/sites/syosetu/chapters.js";
import source from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Syosetu identifies the selected chapter and excludes its index", () => {
  const home = "https://ncode.syosetu.com/n9669bk/";
  const url = "https://ncode.syosetu.com/n9669bk/1/";
  const root = createRoot({
    selectors: {
      '.c-announce a[href="/n9669bk/"]': "Test Book",
      ".p-novel__body": {},
      "h1.p-novel__title": "Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("syosetu rejects a response for a different novel", () => {
  const url = chapters.buildUrl("n9669bk");
  assert.equal(chapters.parse(source, url).length, 2);
  assert.deepEqual(chapters.parse(source.replace("N9669BK", "N9668BK"), url), []);
});
