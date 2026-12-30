import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
import { chapters } from "../../../src/sites/syosetu/chapters.js";
import source from "./source.js";
import test from "node:test";
import { createRoot } from "../parser-harness.js";

test("Syosetu identifies the selected chapter and excludes its index", () => {
  const home = "https://ncode.syosetu.com/n9669bk/";
  const url = "https://ncode.syosetu.com/n9669bk/1/";
  const root = createRoot({
    selectors: {
      '.c-announce a[href="/n9669bk/"]': "Test Book",
      ".p-novel__body": {},
      "h1.p-novel__title": "Chapter 1"
    }
  });
  checkReader(root, url, home);
});

checkChapterSource("Syosetu", chapters, source, "n9669bk", [
  ["another novel", body => body.replace("N9669BK", "N9668BK")]
]);
