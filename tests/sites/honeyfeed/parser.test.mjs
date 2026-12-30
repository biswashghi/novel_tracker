import { checkReader } from "../check-reader.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

test("Honeyfeed identifies the selected chapter and excludes its index", () => {
  const home = "https://www.honeyfeed.fm/novels/32247";
  const url = "https://www.honeyfeed.fm/chapters/101";
  const root = createRoot({
    all: {
      'a[href^="/novels/"], a[href^="https://www.honeyfeed.fm/novels/"]': [
        { href: "https://www.honeyfeed.fm/novels/popular" },
        { href: home, textContent: "Test Book" }
      ]
    },
    selectors: {
      h1: "Chapter 1"
    }
  });
  checkReader(root, url, home);
});

test("recommendations cannot decide the Honeyfeed bookmark", () => {
  const url = "https://www.honeyfeed.fm/chapters/123";
  const links = [
    { href: "https://www.honeyfeed.fm/novels/22", textContent: "Recommendation" },
    { href: "https://www.honeyfeed.fm/novels/33", textContent: "Real Book" }
  ];
  const root = createRoot({
    title: "Chapter 1 - Real Book | Honeyfeed",
    all: {
      'a[href^="/novels/"], a[href^="https://www.honeyfeed.fm/novels/"]': links
    }
  });
  assert.equal(extractPageMetadataFromRoot(root, url).novelHomeUrl, links[1].href);
  root.title = "Chapter 1";
  assert.equal(extractPageMetadataFromRoot(root, url).autoProgressReady, false);
});
