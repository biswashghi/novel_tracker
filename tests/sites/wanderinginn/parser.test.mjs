import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
import { findExistingNovelForSave } from "../../../src/lib/novel-matching.js";
import site from "../../../src/sites/wanderinginn/site.js";
import { chapters } from "../../../src/sites/wanderinginn/chapters.js";
import source from "./source.js";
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
  checkReader(root, url, home, { title: "The Wandering Inn" });
});

test("dated news cannot replace the serial or schedule catalog checks", () => {
  const book = {
    title: "The Wandering Inn",
    sourceSite: "wanderinginn.com",
    novelHomeUrl: "https://wanderinginn.com/table-of-contents/",
    lastReadChapterUrl: "https://wanderinginn.com/2026/01/01/chapter-1/"
  };
  const news = extractPageMetadataFromRoot(
    createRoot({ title: "News" }),
    "https://wanderinginn.com/2026/01/02/announcement/"
  );
  assert.equal(findExistingNovelForSave([book], news), undefined);
  assert.equal(findExistingNovelForSave([news], book), undefined);
  assert.ok(!site.newChapters.workId(news));
  assert.ok(site.newChapters.workId(book));
});

checkChapterSource("The Wandering Inn", chapters, source, undefined, [
  ["an unreadable web row", html => html.replace("Chapter 2", "<span>Changed</span>")]
]);
