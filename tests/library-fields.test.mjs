import test from "node:test";
import assert from "node:assert/strict";
import { changedFields, normalizeTags, novelFields } from "../src/lib/library-fields.js";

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
  assert.equal(normalizeTags(Array.from({ length: 21 }, (_, i) => String(i))).length, 20);
  assert.equal(normalizeTags(["x".repeat(45)])[0].length, 40);
  assert.deepEqual(changedFields({ ...input, future: 1, createdAt: "now" }, book), {});
  assert.deepEqual(changedFields({ rating: "invalid", tags: [], notes: " " }, book), { rating: 0, tags: [], notes: "" });
});
