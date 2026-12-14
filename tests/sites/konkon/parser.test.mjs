import { chapters } from "../../../src/sites/konkon/chapters.js";
import source, { bookPage } from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Konkon identifies the selected chapter and excludes its index", () => {
  const home = "https://konkon.ink/read/test-book";
  const url = "https://konkon.ink/read/chapter/101/chapter-1";
  const root = createRoot({
    selectors: {
      'a[href^="/read/"]:not([href^="/read/chapter/"])': { href: home, textContent: "Test Book" },
      ".prose": {},
      "h1.sr-only": "Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("konkon rejects a paginated chapter list", () => {
  const url = chapters.buildUrl("test-book");
  assert.equal(chapters.parse(source, url).length, 2);
  assert.deepEqual(chapters.parse(bookPage(2), url), []);
});
