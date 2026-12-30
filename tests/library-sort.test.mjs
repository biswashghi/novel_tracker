import test from "node:test";
import assert from "node:assert/strict";
import { SORT_MODES, sortNovels } from "../src/lib/library-sort.js";

const history = (count) => Array.from({ length: count }, () => ({}));
const novels = [
  { title: "Beta", sourceSite: "b.com", rating: 4, createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", chapterHistory: history(5) },
  { title: "Alpha", sourceSite: "c.com", rating: 5, createdAt: "2026-03-01T00:00:00Z", updatedAt: "2026-06-01T00:00:00Z", chapterHistory: history(40) },
  { title: "Gamma", sourceSite: "a.com", rating: 0, createdAt: "2026-02-01T00:00:00Z", updatedAt: "2026-09-20T00:00:00Z", chapterHistory: history(12) }
];
const orders = {
  updated: ["Gamma", "Beta", "Alpha"],
  stale: ["Alpha", "Beta", "Gamma"],
  added: ["Alpha", "Gamma", "Beta"],
  chapters: ["Alpha", "Gamma", "Beta"],
  title: ["Alpha", "Beta", "Gamma"],
  source: ["Gamma", "Beta", "Alpha"],
  rating: ["Alpha", "Beta", "Gamma"],
  new: ["Alpha", "Beta", "Gamma"]
};

test("every public sort has an expected order", () => {
  assert.deepEqual(Object.keys(orders).sort(), [...SORT_MODES].sort());
});

for (const [mode, expected] of Object.entries({ ...orders, unknown: orders.updated })) {
  test("sort by " + mode + " leaves input unchanged", () => {
    const input = structuredClone(novels);
    // A known count ranks above an unknown count, which ranks above none.
    input[0].newChapters = { count: null };
    input[1].newChapters = { count: 2 };
    const before = structuredClone(input);
    assert.deepEqual(sortNovels(input, mode).map((book) => book.title), expected);
    assert.deepEqual(input, before);
  });
}

test("equal sort keys retain the original order", () => {
  const tied = novels.map((novel) => ({ ...novel, updatedAt: novels[0].updatedAt, rating: 1 }));
  assert.deepEqual(sortNovels(tied, "rating"), tied);
});
