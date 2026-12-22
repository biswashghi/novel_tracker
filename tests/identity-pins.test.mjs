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
    const { home, path, otherWork, prefix = "", post } = (await import(`./sites/${site.id}/reader.js`)).default;
    const origin = "https://" + prefix + site.hosts[0];
    const chapter = (n) => origin + path.replaceAll("{n}", n);
    const record = (n, novelHomeUrl) => ({ title: "Test Book", sourceSite: site.hosts[0], novelHomeUrl, lastReadChapterUrl: chapter(n) });
    const book = record(1, post ? chapter(1) : origin + home);
    const other = otherWork || ((value) => value.replace("test-book", "another-title").replace(/\d+/g, "888"));
    result.push(
      [`${site.id}: next chapter`, book, record(2, post ? chapter(2) : origin + home)],
      [`${site.id}: another work`, book, { ...book, title: "Another Title", novelHomeUrl: other(book.novelHomeUrl), lastReadChapterUrl: other(chapter(1)) }],
      [`${site.id}: same title, another work`, book, { ...book, novelHomeUrl: other(book.novelHomeUrl), lastReadChapterUrl: other(chapter(1)) }],
      [`${site.id}: saved without a novel page`, record(1, chapter(1)), book],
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

test("novel identity decisions match the pinned ones the server already merged with", async () => {
  const decisions = Object.fromEntries((await pairs()).map(([name, left, right]) =>
    [name, { left, right, match: matchesNovelIdentity(left, right) }]));
  if (process.env.UPDATE_IDENTITY_PINS === "1") {
    await writeFile(PINS, JSON.stringify(decisions, null, 2) + "\n");
    return;
  }
  const pinned = JSON.parse(await readFile(PINS, "utf8"));
  assert.deepEqual(Object.keys(decisions).sort(), Object.keys(pinned).sort(), "a site was added or removed: regenerate the pins");
  for (const [name, { left, right, match }] of Object.entries(pinned)) {
    assert.equal(matchesNovelIdentity(left, right), match, `${name} changed; see the note at the top of this file`);
  }
});
