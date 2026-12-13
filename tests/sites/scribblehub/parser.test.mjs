import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses ScribbleHub URL shape when DOM is blocked", () => {
  const root = createRoot({
    title: "Just a moment...",
    selectors: {
      "h1": { textContent: "www.scribblehub.com" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.scribblehub.com/read/2291530-scarlet-steel/chapter/2470326/"
  );

  assert.equal(metadata.title, "Scarlet Steel");
  assert.equal(metadata.novelHomeUrl, "https://www.scribblehub.com/series/2291530/scarlet-steel/");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 2470326");
});
