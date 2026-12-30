import test from "node:test";
import assert from "node:assert/strict";
import { SORT_MODES, sortNovels } from "../src/lib/library-sort.js";

// Unique permutations expose swapped comparators. Beta's older reads have
// been compacted. Delta has a new chapter with an unknown count.
function shelf() {
  const history = length => Array.from({ length }, () => ({}));
  return [
    { title: "Beta", sourceSite: "c.com", rating: 2, updatedAt: "2026-03-01", createdAt: "2026-01-01",
      chapterHistory: history(5), earlierChapterCount: 10, newChapters: { count: 4 } },
    { title: "Alpha", sourceSite: "d.com", rating: 5, updatedAt: "2026-02-01", createdAt: "2026-03-01",
      chapterHistory: history(8), newChapters: { count: 2 } },
    { title: "Gamma", sourceSite: "a.com", updatedAt: "2026-04-01", createdAt: "2026-02-01",
      chapterHistory: history(12) },
    { title: "Delta", sourceSite: "b.com", rating: 4, createdAt: "2026-04-01", newChapters: { count: null } }
  ];
}

const orders = {
  updated: ["Gamma", "Beta", "Alpha", "Delta"],
  stale: ["Delta", "Alpha", "Beta", "Gamma"],
  added: ["Delta", "Alpha", "Gamma", "Beta"],
  chapters: ["Beta", "Gamma", "Alpha", "Delta"],
  title: ["Alpha", "Beta", "Delta", "Gamma"],
  source: ["Gamma", "Delta", "Beta", "Alpha"],
  rating: ["Alpha", "Delta", "Beta", "Gamma"],
  new: ["Beta", "Alpha", "Delta", "Gamma"]
};

test("each public sort has a distinct expected order", () => {
  assert.deepEqual(Object.keys(orders).sort(), [...SORT_MODES].sort());
  assert.equal(new Set(Object.values(orders).map(order => order.join())).size, SORT_MODES.length);
});

for (const [mode, expected] of Object.entries({ ...orders, unknown: orders.updated })) {
  test("sort by " + mode + " leaves input unchanged", () => {
    const input = shelf();
    const before = structuredClone(input);
    assert.deepEqual(sortNovels(input, mode).map(book => book.title), expected);
    assert.deepEqual(input, before);
  });
}

for (const mode of ["rating", "chapters", "added", "new"]) {
  test(mode + " breaks ties by recency and retains input order on exact ties", () => {
    const items = [{ title: "C" }, { title: "B", updatedAt: "2026-01-01" }, { title: "A", updatedAt: "2026-01-01" }];
    assert.deepEqual(sortNovels(items, mode).map(book => book.title), ["B", "A", "C"]);
  });
}

test("equal sources sort by title", () => {
  const input = [{ title: "B", sourceSite: "a.com" }, { title: "A", sourceSite: "a.com" }];
  assert.deepEqual(sortNovels(input, "source"), [input[1], input[0]]);
});
