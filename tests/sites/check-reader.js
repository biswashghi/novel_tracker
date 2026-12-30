import assert from "node:assert/strict";
import { extractPageMetadataFromRoot } from "./parser-harness.js";

export function checkReader(root, url, home, expected = {}) {
  const page = extractPageMetadataFromRoot(root, url);
  const fields = { title: "Test Book", novelHomeUrl: home, lastReadChapterLabel: "Chapter 1", ...expected };
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(page[key], value, url + " · " + key);
  assert.notEqual(page.isChapterPage, false, url);
  assert.equal(extractPageMetadataFromRoot(root, home).isChapterPage, false, home);
  return page;
}
