import { parseChapterOrdinal } from "../../../src/lib/chapter-ordinal.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("FanFiction.net identifies the selected chapter and excludes its index", () => {
  const home = "https://www.fanfiction.net/s/123/";
  const url = "https://www.fanfiction.net/s/123/1/Test-Book";
  const root = createRoot({
    selectors: {
      "#storytext, #storycontent": {},
      "#profile_top b": "Test Book",
      "#chap_select option:checked": "1. Chapter 1"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  const mobile = extractPageMetadataFromRoot(root, url.replace("www.", "m."));
  assert.equal(mobile.novelHomeUrl, home);
  assert.equal(mobile.lastReadChapterLabel, page.lastReadChapterLabel);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("FanFiction.net keeps the route number when a chapter has a name", () => {
  const url = "https://m.fanfiction.net/s/123/2/Test-Book";
  const root = createRoot({
    selectors: {
      "#storytext, #storycontent": {},
      "#chap_select option:checked": "2. Arrival"
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.lastReadChapterLabel, "Arrival");
  assert.deepEqual(parseChapterOrdinal(page.lastReadChapterLabel, url), { chapter: 2 });
});
