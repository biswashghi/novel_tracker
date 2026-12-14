import { chapters } from "../../../src/sites/relibrary/chapters.js";
import source from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Re:Library identifies the selected chapter and excludes its index", () => {
  const home = "https://re-library.com/translations/test-book/";
  const url = "https://re-library.com/translations/test-book/volume-1/chapter-1/";
  const root = createRoot({
    selectors: {
      ".entry-content": {},
      "h1.entry-title": "Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("Re:Library handles side chapters and rejects truncated or unlabeled lists", () => {
  const url = chapters.buildUrl("test-book");
  const list = source.replace("chapter-1", "sidestory-one").replace("chapter-2", "alternate-route-two");
  assert.equal(chapters.parse(list, url).length, 2);
  assert.deepEqual(chapters.parse(list.replace("</article>", ""), url), []);
  assert.deepEqual(chapters.parse(list.replace("Chapter 1", ""), url), []);
});
