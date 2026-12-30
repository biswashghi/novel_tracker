import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
import { chapters } from "../../../src/sites/konkon/chapters.js";
import source, { bookPage } from "./source.js";
import test from "node:test";
import { createRoot } from "../parser-harness.js";

test("Konkon identifies the selected chapter and excludes its index", () => {
  const home = "https://konkon.ink/read/test-book";
  const url = "https://konkon.ink/read/chapter/101/chapter-1";
  const root = createRoot({
    selectors: {
      'a[href^="/read/"]:not([href^="/read/chapter/"])': { href: home, textContent: "Test Book" },
      ".prose": {},
      "h1.sr-only": "Chapter 1"
    }
  });
  checkReader(root, url, home);
});

checkChapterSource("Konkon", chapters, source, "test-book", [
  ["a paginated chapter list", () => bookPage(2)]
]);
