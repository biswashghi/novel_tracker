import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Sufficient Velocity identifies the selected chapter and excludes its index", () => {
  const home = "https://forums.sufficientvelocity.com/threads/test-book.123/";
  const url = "https://forums.sufficientvelocity.com/threads/test-book.123/page-1#post-101";
  const root = createRoot({
    selectors: {
      "h1.p-title-value": "Test Book",
      "#js-post-101.threadmark-category-1": createRoot({
        selectors: { ".threadmarkLabel": "Chapter 1", ".message-body .bbWrapper": {} }
      })
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});
