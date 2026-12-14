import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses the Archive of Our Own work and chapter headings", () => {
  const root = createRoot({
    title: "Evitative - Chapter 1 - Vichan - Harry Potter - J. K. Rowling [Archive of Our Own]",
    selectors: {
      "h2.title.heading": { textContent: "Evitative" },
      "#chapters .chapter.preface h3.title": { textContent: "Chapter 1: The Library" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://archiveofourown.org/works/20049589/chapters/47480461?view_adult=true"
  );

  assert.equal(metadata.title, "Evitative");
  assert.equal(metadata.novelHomeUrl, "https://archiveofourown.org/works/20049589");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1: The Library");
});

test("extractPageMetadataFromRoot treats an Archive of Our Own one-shot as chapter 1", () => {
  const root = createRoot({
    title: "Small Work - isthisselfcare [Archive of Our Own]",
    selectors: { "h2.title.heading": { textContent: "Small Work" } }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://archiveofourown.org/collections/fest/works/123456"
  );

  assert.equal(metadata.title, "Small Work");
  assert.equal(metadata.novelHomeUrl, "https://archiveofourown.org/works/123456");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1");
});

test("extractPageMetadataFromRoot marks Archive of Our Own work pages that are not chapters", () => {
  const root = createRoot({ selectors: { "h2.title.heading": { textContent: "All the Young Dudes" } } });

  for (const path of ["navigate", "kudos", "bookmarks", "comments"]) {
    const metadata = extractPageMetadataFromRoot(root, `https://archiveofourown.org/works/10057010/${path}`);
    assert.equal(metadata.isChapterPage, false, path);
    assert.equal(metadata.novelHomeUrl, "https://archiveofourown.org/works/10057010");
  }

  for (const url of [
    "https://archiveofourown.org/works/10057010",
    "https://archiveofourown.org/works/10057010/chapters/22409387"
  ]) {
    assert.equal(extractPageMetadataFromRoot(root, url).isChapterPage, undefined, url);
  }
});
