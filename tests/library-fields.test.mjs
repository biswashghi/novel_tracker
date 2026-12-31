import test from "node:test";
import assert from "node:assert/strict";
import { changedFields, normalizeNotes, normalizeRating, normalizeTags, novelFields } from "../src/lib/library-fields.js";

test("text limits preserve complete emoji at the boundary and omit a split pair", () => {
  assert.deepEqual(normalizeTags(["x".repeat(39) + "📚", "b".repeat(38) + "📚"]), ["x".repeat(39), "b".repeat(38) + "📚"]);
  assert.equal(normalizeNotes("a".repeat(3999) + "📚"), "a".repeat(3999));
});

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
  assert.deepEqual(changedFields(input, book), {}, "equivalent normalized values do not trigger edits");
});

for (const [name, patch, expected] of [
  ["unknown fields and creation time", { future: 1, createdAt: "now" }, {}],
  ["normalized title", { title: " Renamed " }, { title: "Renamed" }],
  ["cleared fields", { rating: "invalid", tags: [], notes: " " }, { rating: 0, tags: [], notes: "" }]
]) {
  test("changed fields — " + name, () => {
    const book = novelFields({ title: "Book", tags: ["One"], notes: "text", rating: 4 }, null, "then");
    assert.deepEqual(changedFields(patch, book), expected);
  });
}

for (const [name, input, expected] of [
  ["case and blank entries", "Fantasy, fantasy , Slow Burn,  , Isekai", ["Fantasy", "Slow Burn", "Isekai"]],
  ["array duplicates", ["a", "b", "a"], ["a", "b"]],
  ["missing tags", null, []],
  ["duplicates after truncation", ["x".repeat(45), "x".repeat(40)], ["x".repeat(40)]]
]) {
  test("normalizeTags — " + name, () => assert.deepEqual(normalizeTags(input), expected));
}

for (const delta of [-1, 0, 1]) {
  test("tag count " + (20 + delta), () => {
    const tags = Array.from({ length: 20 + delta }, (_, i) => "tag-" + i);
    assert.deepEqual(normalizeTags(tags), tags.slice(0, 20));
  });
  test("tag length " + (40 + delta), () => {
    const tag = "x".repeat(40 + delta);
    assert.deepEqual(normalizeTags([tag]), [tag.slice(0, 40)]);
  });
  test("note length " + (4000 + delta), () => {
    const notes = "x".repeat(4000 + delta);
    assert.equal(normalizeNotes(" " + notes + " "), notes.slice(0, 4000));
  });
}

for (const [input, expected] of [
  [-1, 0], [0, 0], [1, 1], [3, 3], [4, 4], [4.6, 5], [5, 5], [6, 5], ["not a number", 0], [Infinity, 0]
]) {
  test("normalizeRating — " + input, () => assert.equal(normalizeRating(input), expected));
}
