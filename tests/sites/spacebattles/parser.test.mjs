import { chapters } from "../../../src/sites/spacebattles/chapters.js";
import source from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("SpaceBattles identifies the selected chapter and excludes its index", () => {
  const home = "https://forums.spacebattles.com/threads/test-book.123/";
  const url = "https://forums.spacebattles.com/threads/test-book.123/page-1#post-101";
  const root = createRoot({
    selectors: {
      "#js-post-999": {},
      "h1.p-title-value": "Test Book",
      "#js-post-101.threadmark-category-1": createRoot({
        selectors: { ".threadmarkLabel": "Chapter 1", ".message-body .bbWrapper": {} }
      })
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(extractPageMetadataFromRoot(root, url.replace("#post-101", "#post-999")).isChapterPage, false);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("spacebattles rejects threadmarks from a different thread", () => {
  const url = chapters.buildUrl("123");
  assert.equal(chapters.parse(source, url).length, 2);
  assert.deepEqual(chapters.parse(source.replace("test-book.123", "other.124"), url), []);
});

test("a missing main-story label invalidates a partial threadmark index", () => {
  const url = chapters.buildUrl("123");
  assert.deepEqual(chapters.parse(source.replace("Chapter 2", "<span>Changed</span>"), url), []);
});
