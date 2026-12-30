import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
import { chapters } from "../../../src/sites/relibrary/chapters.js";
import source from "./source.js";
import test from "node:test";
import { createRoot } from "../parser-harness.js";

test("Re:Library identifies the selected chapter and excludes its index", () => {
  const home = "https://re-library.com/translations/test-book/";
  const url = "https://re-library.com/translations/test-book/volume-1/chapter-1/";
  const root = createRoot({
    selectors: {
      ".entry-content": {},
      "h1.entry-title": "Chapter 1"
    }
  });
  checkReader(root, url, home);
});

const sideChapters = source.replace("chapter-1", "sidestory-one").replace("chapter-2", "alternate-route-two");
checkChapterSource("Re:Library", chapters, sideChapters, "test-book", [
  ["a truncated index", html => html.replace("</article>", "")],
  ["an unlabeled chapter", html => html.replace("Chapter 1", "")]
]);
