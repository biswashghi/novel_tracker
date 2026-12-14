import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses the NovelFire book link and chapter title", () => {
  const root = createRoot({
    selectors: {
      ".booktitle": { textContent: "Lord of the Mysteries" },
      ".chapter-title": { textContent: "Chapter 1 - Crimson" },
      'meta[property="og:image"]': { content: "https://novelfire.net/server-1/lord-of-the-mysteries.jpg" }
    }
  });

  const metadata = extractPageMetadataFromRoot(root, "https://novelfire.net/book/lord-of-the-mysteries/chapter-1");

  assert.equal(metadata.title, "Lord of the Mysteries");
  assert.equal(metadata.novelHomeUrl, "https://novelfire.net/book/lord-of-the-mysteries");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1 - Crimson");
  assert.equal(metadata.coverImageUrl, "https://novelfire.net/server-1/lord-of-the-mysteries.jpg");
});
