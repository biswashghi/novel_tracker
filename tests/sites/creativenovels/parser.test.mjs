import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Creative Novels title split", () => {
  const root = createRoot({
    title: "The Fractured Light | Chapter 1 — The Boy the World Forgot",
    selectors: {
      "h1": { textContent: "Chapter 1 — The Boy the World Forgot" },
      ".breadcrumb a[href], .breadcrumbs a[href], a[href*='/novel/']": {
        href: "https://creativenovels.com/302045/"
      }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://creativenovels.com/302045/chapter-1-the-boy-the-world-forgot/"
  );

  assert.equal(metadata.title, "The Fractured Light");
  assert.equal(metadata.novelHomeUrl, "https://creativenovels.com/302045/");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1 — The Boy the World Forgot");
});
