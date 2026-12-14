import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("The Wandering Inn identifies the selected chapter and excludes its index", () => {
  const home = "https://wanderinginn.com/table-of-contents/";
  const url = "https://wanderinginn.com/2026/01/01/chapter-1/";
  const root = createRoot({
    selectors: {
      ".eyebrow-chapter-label": "Chapter 1",
      ".elementor-widget-theme-post-content": {}
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "The Wandering Inn");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});
