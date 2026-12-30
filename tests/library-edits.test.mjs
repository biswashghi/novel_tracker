import test from "node:test";
import assert from "node:assert/strict";
import { planLibraryEdit } from "../src/lib/library-edits.js";
import { editDraft } from "../server/kindle/library.js";
import { sampleShelf } from "./fixtures/library-parity.js";

const next = "https://example.test/sky/2";
for (const [name, patch, fields, checkpoint = null] of [
  ["no change", { status: "active" }, {}],
  ["label correction", { lastReadChapterLabel: " Clouds " },
    { chapterLabelOverride: { eventId: "sky-start", label: "Clouds" } }],
  ["unchanged normalized URL", { lastReadChapterUrl: "https://example.test/sky/1#note" }, {}],
  ["move and rate", { lastReadChapterUrl: next, lastReadChapterLabel: "Next", rating: 4 },
    { rating: 4 }, { url: next, label: "Next" }],
  ["link", { aliasOf: "river" }, { aliasOf: "river" }]
]) {
  test("plan without modifying the source library — " + name, () => {
    const state = sampleShelf();
    const before = structuredClone(state);
    assert.deepEqual(planLibraryEdit(state, "sky", patch, "sky-start", 1), { generation: 1, fields, checkpoint });
    assert.deepEqual(state, before);
  });
}

// Storage integration covers the URL fields, restores and atomic rollback.
// Exercise the combinations that can only be distinguished with an editor baseline.
for (const [name, id, patch, head, generation, message] of [
  ["stale label", "sky", { lastReadChapterLabel: "old" }, "old", 1, /bookmark moved/],
  ["stale generation", "sky", {}, "sky-start", 2, /restored/],
  ["indirect cycle", "orchard", { aliasOf: "mirror" }, undefined, 1, /circular/],
  ["missing target", "sky", { aliasOf: "absent" }, undefined, 1, /missing/],
  ["deleted book", "gone", {}, undefined, 1, /no longer/],
  ["inherited key", "constructor", {}, undefined, 1, /no longer/]
]) {
  test("refuse an edit with a " + name, () => {
    const state = sampleShelf();
    const before = structuredClone(state);
    assert.throws(() => planLibraryEdit(state, id, patch, head, generation), message);
    assert.deepEqual(state, before);
  });
}

const bookmark = { action: "bookmark", url: next, label: "Next" };
for (const [name, change] of [
  ["unknown action", { action: "erase" }],
  ["filter-only status", { action: "status", status: "all" }],
  ["inherited status", { action: "status", status: "constructor" }],
  ["empty label", { label: "  " }],
  ["oversized label", { label: "x".repeat(301) }],
  ["oversized URL", { url: next.padEnd(2049, "a") }],
  ["embedded credentials", { url: "https://name@example.test/" }],
  ["unsafe scheme", { url: "data:text/html,unsafe" }]
]) {
  test("reject Kindle form — " + name, () => {
    assert.equal(editDraft({ ...bookmark, ...change }), null);
  });
}
