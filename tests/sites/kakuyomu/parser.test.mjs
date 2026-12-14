import { chapters } from "../../../src/sites/kakuyomu/chapters.js";
import source from "./source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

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
  const page = extractPageMetadataFromRoot(root, url);
  assert.equal(page.title, "Test Book");
  assert.equal(page.novelHomeUrl, home);
  assert.equal(page.lastReadChapterLabel, "Chapter 1");
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false);
});

test("kakuyomu rejects an incomplete table of contents", () => {
  const url = chapters.buildUrl("123");
  assert.equal(chapters.parse(source, url).length, 2);
  assert.deepEqual(chapters.parse(source.replace('"publicEpisodeCount":2', '"publicEpisodeCount":3'), url), []);
});
