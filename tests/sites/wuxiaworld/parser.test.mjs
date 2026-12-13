import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot uses Wuxiaworld profile for novel home URL", () => {
  const root = createRoot({
    title: "Chapter 12",
    selectors: {
      ".novel-title": { textContent: "A Practical Guide to Sorcery" },
      ".chapter-title": { textContent: "Chapter 12: Turning Point" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.wuxiaworld.com/novel/a-practical-guide-to-sorcery/chapter-12-turning-point"
  );

  assert.equal(metadata.title, "A Practical Guide to Sorcery");
  assert.equal(metadata.novelHomeUrl, "https://www.wuxiaworld.com/novel/a-practical-guide-to-sorcery");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 12: Turning Point");
});

test("extractPageMetadataFromRoot reads Wuxiaworld's utility-class reader layout", () => {
  const root = createRoot({
    title: "Coiling Dragon - Book 1, Chapter 1 – Early Morning at a Township",
    selectors: {
      "h1": { textContent: "Related Novels" },
      "[class*='-Chapter'] h4": { textContent: "Book 1, Chapter 1 – Early Morning at a Township" }
    },
    all: {
      'a[href$="/novel/coiling-dragon"]': [{ textContent: "" }, { textContent: "Coiling Dragon" }]
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.wuxiaworld.com/novel/coiling-dragon/cd-book-1-chapter-1"
  );

  assert.equal(metadata.title, "Coiling Dragon");
  assert.equal(metadata.novelHomeUrl, "https://www.wuxiaworld.com/novel/coiling-dragon");
  assert.equal(metadata.lastReadChapterLabel, "Book 1, Chapter 1 – Early Morning at a Township");
});

test("extractPageMetadataFromRoot falls back to Wuxiaworld's document title", () => {
  const root = createRoot({ title: "Renegade Immortal - Chapter 1 – Leaving Home" });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.wuxiaworld.com/novel/renegade-immortal/rge-chapter-1"
  );

  assert.equal(metadata.title, "Renegade Immortal");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1 – Leaving Home");
});
