import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Royal Road profile for fiction home URL", () => {
  const root = createRoot({
    title: "Chapter 384 - The Line",
    selectors: {
      ".fic-title h1": { textContent: "Elydes" },
      ".chapter-title": { textContent: "Chapter 384 - The Line" },
      ".fiction-cover img, .thumbnail img": { src: "https://img.example/elydes.jpg" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.royalroad.com/fiction/67742/elydes/chapter/3227191/chapter-384-the-line"
  );

  assert.equal(metadata.title, "Elydes");
  assert.equal(metadata.novelHomeUrl, "https://www.royalroad.com/fiction/67742/elydes");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 384 - The Line");
});

test("extractPageMetadataFromRoot does not use Royal Road chapter heading as novel title", () => {
  const root = createRoot({
    title: "Chapter 384 - The Line - Elydes | Royal Road",
    selectors: {
      "h1": { textContent: "Chapter 384 - The Line" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.royalroad.com/fiction/67742/elydes/chapter/3227191/chapter-384-the-line"
  );

  assert.equal(metadata.title, "Elydes");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 384 - The Line");
});
