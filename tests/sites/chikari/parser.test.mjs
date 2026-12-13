import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot maps Chikari chapters to their canonical series", () => {
  const root = createRoot({
    title: "Chapter 8 · Omniscient Reader",
    selectors: {
      'meta[property="og:image"]': { content: "https://cdn.chikari.moe/omniscient-reader.webp" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://chikari.moe/series/omniscient-reader/8"
  );

  assert.equal(metadata.title, "Omniscient Reader");
  assert.equal(metadata.novelHomeUrl, "https://chikari.moe/series/omniscient-reader");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 8");
  assert.equal(metadata.coverImageUrl, "https://cdn.chikari.moe/omniscient-reader.webp");
});

test("extractPageMetadataFromRoot supports Chikari novels reader routes", () => {
  const root = createRoot({
    title: "Chapter 2 — The Academy’s Weapon Replicator",
    selectors: {
      'main header a[href^="/novels/"]': { textContent: "The Academy’s Weapon Replicator" },
      'main header a[href^="/novels/"] + p': {
        textContent: "Chapter 1 (1) - The Academy's Weapon Replicator"
      },
      "main h2": { textContent: "Comments (4)" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://chikari.moe/novels/the-academys-weapon-replicator/2"
  );

  assert.equal(metadata.title, "The Academy’s Weapon Replicator");
  assert.equal(metadata.novelHomeUrl, "https://chikari.moe/novels/the-academys-weapon-replicator");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1 (1) - The Academy's Weapon Replicator");
  assert.equal(metadata.autoProgressReady, true);
});

test("extractPageMetadataFromRoot marks an unhydrated Chikari novel reader as not ready", () => {
  const root = createRoot({
    title: "Chapter 2 — The Academy’s Weapon Replicator"
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://chikari.moe/novels/the-academys-weapon-replicator/2"
  );

  assert.equal(metadata.autoProgressReady, false);
});

test("extractPageMetadataFromRoot prefers Chikari's published chapter label over its numeric route id", () => {
  const root = createRoot({
    title: "Chapter 972 — The Academy’s Weapon Replicator",
    selectors: {
      'main header a[href^="/novels/"]': { textContent: "The Academy’s Weapon Replicator" },
      'main header a[href^="/novels/"] + p': { textContent: "Chapter 603: Salvation (2)" },
      "main h2": { textContent: "Comments" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://chikari.moe/novels/the-academys-weapon-replicator/972"
  );

  assert.equal(metadata.lastReadChapterLabel, "Chapter 603: Salvation (2)");
});

test("extractPageMetadataFromRoot strips Chikari's site suffix from series Open Graph titles", () => {
  const root = createRoot({
    selectors: {
      'meta[property="og:title"]': { content: "Chapter 304 · Omniscient Reader · chikari.moe" },
      "main h2": { textContent: "Comments (1)" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://chikari.moe/series/omniscient-reader/304"
  );

  assert.equal(metadata.title, "Omniscient Reader");
  assert.equal(metadata.novelHomeUrl, "https://chikari.moe/series/omniscient-reader");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 304");
  assert.equal(metadata.autoProgressReady, true);
});

test("the image reader measures the page strip independently of the surrounding navigation", () => {
  const strip = {};
  const root = createRoot({ selectors: { 'img[alt="Page 1"]': { parentElement: strip } } });
  assert.equal(globalThis.NovelTrackerPageMetadata.readerRoot(root, new URL("https://chikari.moe/series/test/8")), strip);
});
