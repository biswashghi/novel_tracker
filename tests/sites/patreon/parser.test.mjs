import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Patreon profile for post title", () => {
  const root = createRoot({
    title: "Patreon post",
    selectors: {
      "[data-tag='post-title']": { textContent: "6.18 - Appendix [T3]" },
      'meta[property="og:url"]': { content: "https://www.patreon.com/posts/6-18-appendix-t3-157061502" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.patreon.com/posts/6-18-appendix-t3-157061502"
  );

  assert.equal(metadata.title, "6.18 - Appendix [T3]");
  assert.equal(metadata.lastReadChapterLabel, "6.18 - Appendix [T3]");
});

test("locked previews retain manual metadata without advancing the bookmark", () => {
  const url = "https://www.patreon.com/creator/posts/test-book-10001";
  const root = createRoot({ selectors: {
    "[data-tag='post-title']": "Chapter 2",
    '[data-tag="teaser-post-content"], [data-tag="locked_post_join_button_membership_incentives"]': "Preview"
  } });
  const metadata = extractPageMetadataFromRoot(root, url);
  assert.equal(metadata.title, "Chapter 2");
  assert.equal(metadata.isChapterPage, false);
  assert.equal(extractPageMetadataFromRoot(root, "https://www.patreon.com/creator/posts").isChapterPage, false);
});
