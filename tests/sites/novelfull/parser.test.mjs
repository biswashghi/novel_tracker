import assert from "node:assert/strict";
import test from "node:test";
import site from "../../../src/sites/novelfull/site.js";
import { checkSerial } from "../check-serial.js";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "#chapter-content", { ".truyen-title": "Test Book" });

test("NovelFull removes only the repeated book title and preserves the chapter URL", () => {
  const url = "https://novelfull.net/the-journey/chapter-12-a-turn.html?theme=dark#p3";
  for (const heading of ["The Journey - Chapter 12: A Turn", "Chapter 12: A Turn"]) {
    const root = createRoot({ selectors: {
      ".truyen-title": "The Journey",
      ".chapter-title": heading,
      "#chapter-content": "Example paragraph"
    } });
    const chapter = extractPageMetadataFromRoot(root, url);
    assert.equal(chapter.title, "The Journey");
    assert.equal(chapter.novelHomeUrl, "https://novelfull.net/the-journey.html");
    assert.equal(chapter.lastReadChapterUrl, url);
    assert.equal(chapter.lastReadChapterLabel, "Chapter 12: A Turn");
  }
});

test("NovelFull ignores paginated indexes, navigation and sign-in prompts", () => {
  const root = createRoot({ selectors: { ".chapter-title": "Chapter 3", "#chapter-content": "Example paragraph" } });
  for (const path of ["/test-book.html?page=2", "/test-book/reviews.html", "/genre/Fantasy"]) {
    const url = "https://novelfull.net" + path;
    assert.equal(site.identity.chapter(url), "");
    assert.equal(extractPageMetadataFromRoot(root, url).isChapterPage, false);
  }
  const login = createRoot({ selectors: { "#chapter-content": "Please log in to continue" } });
  assert.equal(extractPageMetadataFromRoot(login, "https://novelfull.net/test-book/chapter-3.html").isChapterPage, false);
});
