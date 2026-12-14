import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot maps ReadNovelFull chapters to the novel's .html page", () => {
  const root = createRoot({
    selectors: {
      ".novel-title": { textContent: "Second World" },
      // What a phone-width page serves: abbreviated text, full title attribute.
      ".chr-title": { textContent: "C1 - 1.  Beta Test", title: "Chapter 1 - 1.  Beta Test" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://readnovelfull.com/second-world/chapter-1-1-beta-test.html"
  );

  assert.equal(metadata.title, "Second World");
  assert.equal(metadata.novelHomeUrl, "https://readnovelfull.com/second-world.html");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1 - 1. Beta Test");
});
