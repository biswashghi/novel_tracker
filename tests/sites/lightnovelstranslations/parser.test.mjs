import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Light Novels Translations URL shape and avoids nav headings", () => {
  const root = createRoot({
    title: "Chapter 364: Approaching The Seventh",
    selectors: {
      "h1": { textContent: "3 bar menu" },
      ".book-cover img, .novel-cover img, img[alt*='cover' i]": {
        src: "https://lightnovelstranslations.com/cover.jpg"
      }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://lightnovelstranslations.com/novel/i-became-a-living-cheat/chapter-364-approaching-the-seventh/"
  );

  assert.equal(metadata.title, "I Became A Living Cheat");
  assert.equal(metadata.novelHomeUrl, "https://lightnovelstranslations.com/novel/i-became-a-living-cheat/");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 364: Approaching The Seventh");
});

test("a Light Novels Translations chapter heading drops the novel's title in front", () => {
  const url = "https://lightnovelstranslations.com/novel/ambition-of-oda-nobuna/volume-5-chapter-6-part-3/";
  const heading = createRoot({ selectors: { ".chapter-title": "Ambition of Oda Nobuna — Volume 5 Chapter 6 Part 3" } });
  assert.equal(extractPageMetadataFromRoot(heading, url).lastReadChapterLabel, "Volume 5 Chapter 6 Part 3");
  // Before the page's script renders the heading, only the title has it.
  const titleOnly = createRoot({ title: "Ambition of Oda Nobuna — Volume 5 Chapter 6 Part 3 | LNT" });
  assert.equal(extractPageMetadataFromRoot(titleOnly, url).lastReadChapterLabel, "Volume 5 Chapter 6 Part 3");
});
