import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Honeyfeed identifies the selected chapter and excludes its index", () => {
  const home = "https://www.honeyfeed.fm/novels/32247";
  const url = "https://www.honeyfeed.fm/chapters/101";
  const root = createRoot({
    all: {
      'a[href^="/novels/"], a[href^="https://www.honeyfeed.fm/novels/"]': [
        { href: "https://www.honeyfeed.fm/novels/popular" },
        { href: home, textContent: "Test Book" }
      ]
    },
    selectors: {
      h1: "Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});
