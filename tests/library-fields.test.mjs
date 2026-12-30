import test from "node:test";
import assert from "node:assert/strict";
import { changedFields, normalizeRating, normalizeTags, novelFields } from "../src/lib/library-fields.js";

test("field normalization keeps bounds, unknown state and creation defaults", () => {
  const input = { lastReadChapterUrl: "https://www.example.test/book", title: " Book ",
    notes: "x".repeat(5000), tags: "One, one, , Two   words", rating: 7 };
  const book = novelFields(input, null, "then");
  assert.equal(book.title, "Book");
  assert.equal(book.sourceSite, "example.test");
  assert.equal(book.notes.length, 4000);
  assert.deepEqual(book.tags, ["One", "Two words"]);
  assert.equal(book.rating, 5);
  assert.equal(book.status, "active");
  assert.equal(book.createdAt, "then");
  for (const [patch, expected] of [
    [{ ...input, future: 1, createdAt: "now" }, {}],
    [{ title: " Renamed " }, { title: "Renamed" }],
    [{ rating: "invalid", tags: [], notes: " " }, { rating: 0, tags: [], notes: "" }]
  ]) assert.deepEqual(changedFields(patch, book), expected, JSON.stringify(Object.keys(patch)));
});

test("tags normalize strings and arrays before applying bounds", () => {
  const tags = Array.from({ length: 21 }, (_, i) => "tag-" + i);
  for (const [value, expected] of [
    ["Fantasy, fantasy , Slow Burn,  , Isekai", ["Fantasy", "Slow Burn", "Isekai"]],
    [["a", "b", "a"], ["a", "b"]],
    [null, []],
    [tags, tags.slice(0, 20)],
    [["x".repeat(45), "x".repeat(40)], ["x".repeat(40)]]
  ]) assert.deepEqual(normalizeTags(value), expected, JSON.stringify(value));
});

test("ratings round and clamp to an integer between zero and five", () => {
  for (const [input, expected] of [[3, 3], [4.6, 5], [-2, 0], [9, 5], ["not a number", 0], [Infinity, 0]]) {
    assert.equal(normalizeRating(input), expected, String(input));
  }
});
