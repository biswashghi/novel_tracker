import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Shin Translations chapter stripping", () => {
  const root = createRoot({
    title: "Starting a New Life for the Discarded All-Rounder Vol. 7 Chapter 26 Part 3 – Shin Translations",
    selectors: {
      "h1": {
        textContent: "Starting a New Life for the Discarded All-Rounder Vol. 7 Chapter 26 Part 3"
      },
      'meta[property="og:image"]': { content: "https://shintranslations.com/cover.png" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://shintranslations.com/starting-a-new-life-for-the-discarded-all-rounder-vol-7-chapter-26-part-3/"
  );

  assert.equal(metadata.title, "Starting a New Life for the Discarded All-Rounder");
  assert.equal(metadata.novelHomeUrl, "https://shintranslations.com");
  assert.equal(
    metadata.lastReadChapterLabel,
    "Starting a New Life for the Discarded All-Rounder Vol. 7 Chapter 26 Part 3"
  );
});

test("extractPageMetadataFromRoot resolves Shin Translations abbreviations to their series", () => {
  const root = createRoot({
    title: "TNG Vol. 22 Chapter 4 Part 2 – Shin Translations",
    selectors: { "h1": { textContent: "TNG Vol. 22 Chapter 4 Part 2" } },
    all: {
      "a[href*='/series/']": [
        { href: "https://shintranslations.com/series/", textContent: "Series" },
        {
          href: "https://shintranslations.com/series/starting-a-new-life-for-the-discarded-all-rounder-dar/",
          textContent: "Starting a New Life for the Discarded All-Rounder (DAR)"
        },
        { href: "https://shintranslations.com/series/the-new-gate-tng-toc/", textContent: "THE NEW GATE (TNG)" }
      ]
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://shintranslations.com/chapter/tng-vol-22-chapter-4-part-2/"
  );

  assert.equal(metadata.title, "THE NEW GATE");
  assert.equal(metadata.novelHomeUrl, "https://shintranslations.com/series/the-new-gate-tng-toc/");
  assert.equal(metadata.lastReadChapterLabel, "TNG Vol. 22 Chapter 4 Part 2");
});

test("a root-level Shin Translations chapter finds its series page in the site menu", () => {
  const root = createRoot({
    title: "The Exiled Reincarnated Noble Lives Freely Vol. 4 Chapter 5 Part 3 – Shin Translations",
    selectors: { h1: { textContent: "The Exiled Reincarnated Noble Lives Freely Vol. 4 Chapter 5 Part 3" } },
    all: {
      "a[href*='/series/']": [
        { href: "https://shintranslations.com/series/the-exiled-reincarnated-noble-lives-freely-ternlf/", textContent: "The Exiled Reincarnated Noble Lives Freely (TERNLF)" },
        { href: "https://shintranslations.com/series/the-exiled-reincarnated-noble-ternb/", textContent: "A shorter lookalike (TERNB)" }
      ]
    }
  });
  const metadata = extractPageMetadataFromRoot(root, "https://shintranslations.com/the-exiled-reincarnated-noble-lives-freely-vol-4-chapter-5-part-3/");
  assert.equal(metadata.title, "The Exiled Reincarnated Noble Lives Freely");
  assert.equal(metadata.novelHomeUrl, "https://shintranslations.com/series/the-exiled-reincarnated-noble-lives-freely-ternlf/");
});
