import { checkChapterSource } from "../check-chapter-source.js";
import { checkReader } from "../check-reader.js";
import { chapters } from "../../../src/sites/kakuyomu/chapters.js";
import source from "./source.js";
import test from "node:test";
import { createRoot } from "../parser-harness.js";

test("Kakuyomu identifies the selected chapter and excludes its index", () => {
  const home = "https://kakuyomu.jp/works/123";
  const url = "https://kakuyomu.jp/works/123/episodes/101";
  const root = createRoot({
    selectors: {
      ".widget-episodeBody": {},
      "#worksEpisodesEpisodeHeader-workInfo h1 a": "Test Book",
      "#worksEpisodesEpisodeHeader-workInfo h2": "Chapter 1"
    }
  });
  checkReader(root, url, home);
});

checkChapterSource("Kakuyomu", chapters, source, "123", [
  ["an incomplete index", body => body.replace('"publicEpisodeCount":2', '"publicEpisodeCount":3')]
]);
