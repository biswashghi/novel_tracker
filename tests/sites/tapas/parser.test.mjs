import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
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
  checkReader(root, url, home);
});

checkChapterSource("Tapas", chapters, source, "266411", [
  ["another series", xml => xml.replace("266411", "266412")],
  ["a truncated feed", xml => xml.replace("</rss>", "")]
]);

test("Tapas waits while metadata still belongs to the previous episode", () => {
  const root = createRoot({
    selectors: {
      'meta[name="twitter:app:url:iphone"]': "tapastic://series/266411/episodes/101",
      'meta[property="og:title"]': "Read Test Book :: Chapter 1 | Tapas Community",
      "#episode-102 article.main__body--book": {}
    }
  });
  assert.equal(extractPageMetadataFromRoot(root, "https://tapas.io/episode/102").autoProgressReady, false);
});
