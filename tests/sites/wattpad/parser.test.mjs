import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot finds the Wattpad story from its title link", () => {
  const root = createRoot({
    title: "Empire of Ashes - Preview - Wattpad",
    selectors: {
      "h2.title": { textContent: "Empire of Ashes" },
      "h1.h2": { textContent: "Preview" },
      "img.cover": { src: "https://img.wattpad.com/cover/66766637-288-k635916.jpg" }
    },
    all: {
      "a[href*='/story/']": [
        { href: "https://www.wattpad.com/story/25279524", textContent: "Community Happenings" },
        { href: "https://www.wattpad.com/story/66766637-empire-of-ashes?ref=nav", textContent: "Empire of Ashes" }
      ]
    }
  });

  const metadata = extractPageMetadataFromRoot(root, "https://www.wattpad.com/235603347-empire-of-ashes-preview");

  assert.equal(metadata.title, "Empire of Ashes");
  assert.equal(metadata.novelHomeUrl, "https://www.wattpad.com/story/66766637-empire-of-ashes");
  assert.equal(metadata.lastReadChapterLabel, "Preview");
  assert.equal(metadata.coverImageUrl, "https://img.wattpad.com/cover/66766637-288-k635916.jpg");
});

test("extractPageMetadataFromRoot falls back to the Wattpad cover's story id", () => {
  const root = createRoot({
    selectors: {
      "h2.title": { textContent: "Empire of Ashes" },
      "img[src*='/cover/']": { src: "https://img.wattpad.com/cover/66766637-64-k635916.jpg" }
    }
  });

  const metadata = extractPageMetadataFromRoot(root, "https://www.wattpad.com/235603347-empire-of-ashes-preview");

  assert.equal(metadata.novelHomeUrl, "https://www.wattpad.com/story/66766637");
});
