import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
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
  checkReader(root, url, home);
  assert.equal(extractPageMetadataFromRoot(root, url.replace("#post-101", "#post-999")).isChapterPage, false);
});

checkChapterSource("SpaceBattles", chapters, source, "123", [
  ["another thread", html => html.replace("test-book.123", "other.124")],
  ["a missing main-story label", html => html.replace("Chapter 2", "<span>Changed</span>")]
]);
