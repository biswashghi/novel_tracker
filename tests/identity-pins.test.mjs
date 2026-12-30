import { readerFixture } from "./sites/reader-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { SITES } from "../src/sites/index.js";
import { matchesNovelIdentity } from "../src/lib/sync-core.js";

// The server merges novels with matchesNovelIdentity, using whatever site
// rules it was deployed with, while installed clients keep their own. A
// changed decision therefore changes merges for readers on every version.
// Regenerate with UPDATE_IDENTITY_PINS=1 only when that change is intended.
const PINS = new URL("./fixtures/identity-pins.json", import.meta.url);

async function pairs() {
  const result = [];
  for (const site of SITES) {
    const { chapter, createNovel: record, otherWork: other, post, singleWork } = await readerFixture(site);
    const book = record(1);
    result.push(
      [`${site.id}: next chapter`, book, record(2)],
      [`${site.id}: another work`, book, { ...book, title: "Another Title", novelHomeUrl: other(book.novelHomeUrl), lastReadChapterUrl: other(chapter(1)) }],
      [`${site.id}: same title, another work`, book, { ...book, novelHomeUrl: other(book.novelHomeUrl), lastReadChapterUrl: other(chapter(1)) }, post || singleWork ? undefined : false],
      [`${site.id}: saved without a novel page`, record(1, chapter(1)), book, true],
      [`${site.id}: same title on another site`, book, { ...book, sourceSite: "example.test", novelHomeUrl: "https://example.test/test-book", lastReadChapterUrl: "https://example.test/test-book/1" }]
    );
  }
  result.push(
    ["unsupported: same title and site", { title: "Book", sourceSite: "example.test", novelHomeUrl: "https://example.test/a", lastReadChapterUrl: "https://example.test/a/1" },
      { title: "Book", sourceSite: "example.test", novelHomeUrl: "", lastReadChapterUrl: "https://example.test/b/1" }],
    ["unsupported: different novel pages", { title: "Book", sourceSite: "example.test", novelHomeUrl: "https://example.test/a", lastReadChapterUrl: "https://example.test/a/1" },
      { title: "Book", sourceSite: "example.test", novelHomeUrl: "https://example.test/b", lastReadChapterUrl: "https://example.test/b/1" }]
  );
  return result;
}

const scenarios = await pairs();
if (process.env.UPDATE_IDENTITY_PINS === "1") {
  const decisions = Object.fromEntries(scenarios.map(([name, left, right]) =>
    [name, { left, right, match: matchesNovelIdentity(left, right) }]));
  await writeFile(PINS, JSON.stringify(decisions, null, 2) + "\n");
} else {
  const pinned = JSON.parse(await readFile(PINS, "utf8"));
  test("identity pins cover every registered scenario", () => {
    assert.deepEqual(Object.keys(pinned).sort(), scenarios.map(([name]) => name).sort());
  });
  for (const [name, currentLeft, currentRight, required] of scenarios) {
    test("identity — " + name, () => {
      const { left, right, match } = pinned[name];
      // Independent adapter rules cannot be changed by regenerating pins.
      if (required !== undefined) {
        assert.equal(match, required);
        assert.deepEqual([currentLeft, currentRight], [left, right]);
      }
      assert.equal(matchesNovelIdentity(left, right), match, name + " changed; review the saved identity decision");
    });
  }
}
