import test from "node:test";
import assert from "node:assert/strict";
import { queryLibrary, paginateLibrary } from "../src/lib/library-query.js";
import { buildLibraryView, readingHistory, selectRecentWorks } from "../src/lib/library-view.js";
import { materializeNovels } from "../src/lib/sync-core.js";
import { browse } from "../server/kindle/library.js";
import { sampleShelf } from "./fixtures/library-parity.js";

const ids = (works) => works.map(({ id }) => id);
const orchard = ["orchard"];

// The full library matches status on the source. Kindle matches the primary
// status, searches chapter labels and does not search private notes.
for (const [name, filters, library, kindle] of [
  ["case and whitespace", { q: "  éTÉ " }, orchard, orchard],
  ["tag text", { q: "summer" }, orchard, orchard],
  ["chapter", { q: "chapter 3" }, [], orchard],
  ["notes", { q: "DAFFODILS" }, orchard, []],
  ["matching linked status", { q: "mirror", status: "paused" }, orchard, []],
  ["matching primary status", { q: "mirror", status: "active" }, [], orchard],
  ["no matches", { q: "missing" }, [], []]
]) {
  test("library and Kindle search by " + name, () => {
    const state = sampleShelf();
    const { works } = buildLibraryView(materializeNovels(state));
    const before = structuredClone(works);
    assert.deepEqual(ids(queryLibrary(works, filters)), library);
    const result = browse(state, filters);
    assert.deepEqual(ids(result.items), kindle);
    assert.equal(result.pages, 1);
    assert.deepEqual(works, before);
  });
}

for (const [filters, expected] of [
  [{ status: "paused", tag: "Summer" }, []],
  [{ q: "DAFFODILS", tag: "Garden" }, orchard],
  [{ q: "mirror", tag: "Garden" }, []],
  [{ sort: "rating" }, ["river", "orchard", "sky", "ocean", "dusk", "sun"]]
]) {
  test("filter on one source before sorting — " + JSON.stringify(filters), () => {
    const { works } = buildLibraryView(materializeNovels(sampleShelf()));
    assert.deepEqual(ids(queryLibrary(works, filters)), expected);
  });
}

const first = ["sky", "ocean", "dusk", "sun", "orchard"];
for (const [page, expectedPage, expected] of [
  [undefined, 1, first], ["bad", 1, first], [-1, 1, first], ["1.9", 1, first], [999, 2, ["river"]]
]) {
  test("Kindle clamps page " + page + " after sorting", () => {
    const result = browse(sampleShelf(), { page, sort: "unknown", status: "unknown" });
    assert.deepEqual([result.filters.page, result.pages, result.count, ids(result.items)], [expectedPage, 2, 6, expected]);
  });
}

test("an empty library retains one page", () => {
  assert.deepEqual(paginateLibrary([], 0, 5), { page: 1, pages: 1, count: 0, items: [] });
});

for (const [includeLinked, labels] of [[false, ["Chapter 1"]], [true, ["Chapter 3", "Chapter 1"]]]) {
  test("reading history includes linked sources — " + includeLinked, () => {
    const records = materializeNovels(sampleShelf());
    const original = structuredClone(records);
    const { works } = buildLibraryView(records, {});
    const linked = works.find(work => work.id === "orchard");
    assert.equal(linked.continueFrom.id, "mirror");
    assert.equal(linked.newChapters, null);
    assert.deepEqual(readingHistory(linked, { includeLinked }).map(item => item.label), labels);
    assert.deepEqual(records, original);
  });
}

for (const [excludeId, expected] of [
  [undefined, ["sky", "ocean", "orchard"]],
  ["orchard", ["sky", "ocean", "river"]],
  ["mirror", ["sky", "ocean", "river"]]
]) {
  test("recent works exclude " + (excludeId || "nothing"), () => {
    const records = materializeNovels(sampleShelf());
    const original = structuredClone(records);
    const eligible = ({ status }) => ["active", "paused"].includes(status);
    assert.deepEqual(ids(selectRecentWorks(records, { excludeId, limit: 3, eligible })), expected);
    assert.deepEqual(records, original);
  });
}
