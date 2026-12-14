import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Re:Library identifies the selected chapter and excludes its index", () => {
  const home = "https://re-library.com/translations/test-book/";
  const url = "https://re-library.com/translations/test-book/volume-1/chapter-1/";
  const root = createRoot({
    selectors: {
      "h1.entry-title": "Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});
