import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses NovelBin profile for novel home URL", () => {
  const root = createRoot({
    title: "Chapter 101",
    selectors: {
      ".info h3": { textContent: "Shadow Slave" },
      ".chr-title": { textContent: "Chapter 101: Into the Dark" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://novelbin.com/b/shadow-slave/chapter-101-into-the-dark"
  );

  assert.equal(metadata.title, "Shadow Slave");
  assert.equal(metadata.novelHomeUrl, "https://novelbin.com/b/shadow-slave");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 101: Into the Dark");
});
