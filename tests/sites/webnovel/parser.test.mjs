import test from "node:test";
import assert from "node:assert/strict";

import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("extractPageMetadataFromRoot reads the Webnovel chapter the URL names", () => {
  const root = createRoot({
    title: "Shadow Slave Chapter 1 - Nightmare Begins - WebNovel",
    selectors: {
      'a[href$="/book/shadow-slave_22196546206090805"]': { textContent: "Shadow Slave" },
      '[data-cid="59583457017254387"] h1': { textContent: "Chapter 1: Nightmare Begins" },
      'img[src*="/bookcover/22196546206090805/"], img[data-src*="/bookcover/22196546206090805/"]': {
        dataset: { src: "//img.example/bookcover/22196546206090805/300.jpg" }
      },
      'meta[property="og:image"]': "https://example.com/site-logo.png",
      ".cha-tit h1": { textContent: "Chapter 0: Earlier Chapter Still In The Page" }
    }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.webnovel.com/book/shadow-slave_22196546206090805/nightmare-begins_59583457017254387"
  );

  assert.equal(metadata.title, "Shadow Slave");
  assert.equal(metadata.coverImageUrl, "https://img.example/bookcover/22196546206090805/300.jpg");
  assert.equal(metadata.novelHomeUrl, "https://www.webnovel.com/book/shadow-slave_22196546206090805");
  assert.equal(metadata.lastReadChapterLabel, "Chapter 1: Nightmare Begins");
});

test("extractPageMetadataFromRoot reads the Webnovel phone reader's chapter in view, not the first one", () => {
  // m.webnovel.com after scrolling from 0881 into 0882: the URL and document
  // title follow the chapter in view; the first <h1>, the canonical link and
  // og:title are still 0881's.
  const url = "https://m.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305/0882-the-conclusion_91701528104072340";
  const chapterBlock = (heading) => ({ parentElement: { querySelector: (selector) => (selector === "h1" ? { textContent: heading } : null) } });
  const root = createRoot({
    title: "Harry Potter: The Golden Viper Chapter 884 - 0882 The Conclusion - WebNovel",
    selectors: {
      "#content-91701528104072340": chapterBlock("0882 The Conclusion"),
      "#content-91676865864990682": chapterBlock("0881 Finished?"),
      "h1": { textContent: "0881 Finished?" },
      'link[rel="canonical"]': { href: "https://m.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305/0881-finished_91676865864990682" },
      'meta[property="og:title"]': { content: "Harry Potter: The Golden Viper Chapter 883 - 0881 Finished? - WebNovel" }
    }
  });

  const metadata = extractPageMetadataFromRoot(root, url);

  // Numbered from the document title, as the desktop reader's heading is.
  assert.equal(metadata.lastReadChapterLabel, "Chapter 884: 0882 The Conclusion");
  assert.equal(metadata.lastReadChapterUrl, url);
  assert.equal(metadata.title, "Harry Potter: The Golden Viper");
  // Filed with the desktop site's reads of the same book.
  assert.equal(metadata.novelHomeUrl, "https://www.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305");
  assert.equal(metadata.sourceSite, "webnovel.com");
});

test("extractPageMetadataFromRoot falls back to the Webnovel document title, then the URL, for the chapter", () => {
  const url = "https://m.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305/0882-the-conclusion_91701528104072340";
  const staleHeading = { "h1": { textContent: "0881 Finished?" } };

  const fromTitle = extractPageMetadataFromRoot(
    createRoot({ title: "Harry Potter: The Golden Viper Chapter 884 - 0882 The Conclusion - WebNovel", selectors: staleHeading }),
    url
  );
  assert.equal(fromTitle.lastReadChapterLabel, "Chapter 884: 0882 The Conclusion");

  // A title still naming another chapter never numbers this one's heading.
  const staleTitle = extractPageMetadataFromRoot(
    createRoot({
      title: "Harry Potter: The Golden Viper Chapter 883 - 0881 Finished? - WebNovel",
      selectors: {
        ...staleHeading,
        "#content-91701528104072340": { parentElement: { querySelector: () => ({ textContent: "0882 The Conclusion" }) } }
      }
    }),
    url
  );
  assert.equal(staleTitle.lastReadChapterLabel, "0882 The Conclusion");

  const fromUrl = extractPageMetadataFromRoot(createRoot({ title: "WebNovel", selectors: staleHeading }), url);
  assert.equal(fromUrl.lastReadChapterLabel, "0882 The Conclusion");
  assert.equal(fromUrl.title, "Harry Potter The Golden Viper");
});

test("extractPageMetadataFromRoot files a Webnovel phone-site novel page under the www page", () => {
  const metadata = extractPageMetadataFromRoot(
    createRoot({}),
    "https://m.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305"
  );

  assert.equal(metadata.isChapterPage, false);
  assert.equal(metadata.novelHomeUrl, "https://www.webnovel.com/book/harry-potter-the-golden-viper_26628589806966305");
});

test("extractPageMetadataFromRoot ignores a Webnovel bot-check page's heading", () => {
  const root = createRoot({
    title: "Just a moment...",
    selectors: { "h1": { textContent: "www.webnovel.com" } }
  });

  const metadata = extractPageMetadataFromRoot(
    root,
    "https://www.webnovel.com/book/supreme-magus_12820870105509205/a-new-beginning_34415834751367671"
  );

  assert.equal(metadata.title, "Supreme Magus");
  assert.equal(metadata.lastReadChapterLabel, "A New Beginning");
});

test("scoped reading follows the URL on mobile and desktop, with a document fallback", () => {
  const reader = {};
  const root = createRoot({ selectors: { '[data-cid="312"], #chapter-312, #content-312': reader } });
  for (const host of ["m", "www"]) {
    const url = new URL(`https://${host}.webnovel.com/book/test_88/chapter-1_312`);
    assert.equal(globalThis.NovelTrackerPageMetadata.readerRoot(root, url), reader);
    url.pathname = "/book/test_88/chapter-2_313";
    assert.equal(globalThis.NovelTrackerPageMetadata.readerRoot(root, url), root);
  }
});
