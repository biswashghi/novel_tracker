import { chapters } from "../../../src/sites/tapas/chapters.js";
import source from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Tapas identifies the selected chapter and excludes its index", () => {
  const home = "https://tapas.io/series/266411";
  const url = "https://tapas.io/episode/101";
  const root = createRoot({
    selectors: {
      'meta[name="twitter:app:url:iphone"]': "tapastic://series/266411/episodes/101",
      'meta[property="og:title"]': "Read Test Book :: Chapter 1 | Tapas Community",
      "#episode-101 article.main__body--book": {}
    }
  });
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("tapas rejects an RSS channel for a different series", () => {
  const url = chapters.buildUrl("266411");
  assert.equal(chapters.parse(source, url).length, 2);
  assert.deepEqual(chapters.parse(source.replace("266411", "266412"), url), []);
});

test("Tapas waits while metadata still belongs to the previous episode", () => {
  const root = createRoot({
    selectors: {
      'meta[name="twitter:app:url:iphone"]': "tapastic://series/266411/episodes/101",
      'meta[property="og:title"]': "Read Test Book :: Chapter 1 | Tapas Community",
      "#episode-102 article.main__body--book": {}
    }
  });
  assert.equal(extractPageMetadataFromRoot(root, "https://tapas.io/episode/102").autoProgressReady, false);
  assert.deepEqual(chapters.parse(source.replace("</rss>", ""), chapters.buildUrl("266411")), []);
});
