import test from "node:test";
import assert from "node:assert/strict";
import { planLibraryEdit } from "../src/lib/library-edits.js";
import { sampleShelf } from "./fixtures/library-parity.js";

test("edit planning leaves the library untouched and guards the editor baseline", () => {
  const state = sampleShelf();
  const before = structuredClone(state);
  const plan = (patch, head = "sky-start", generation = 1) => planLibraryEdit(state, "sky", patch, head, generation);
  assert.deepEqual(plan({ status: "active" }).fields, {});
  assert.deepEqual(plan({ status: "paused" }, "old").fields, { status: "paused" });
  assert.deepEqual(plan({ lastReadChapterLabel: "Clouds" }).fields,
    { chapterLabelOverride: { eventId: "sky-start", label: "Clouds" } });
  assert.deepEqual(plan({ lastReadChapterUrl: "https://example.test/sky/2", lastReadChapterLabel: "Next", rating: 4 }),
    { generation: 1, fields: { rating: 4 }, checkpoint: { url: "https://example.test/sky/2", label: "Next" } });
  assert.throws(() => plan({ lastReadChapterLabel: "old" }, "old"), /bookmark moved/);
  assert.throws(() => plan({}, "sky-start", 2), /restored/);
  assert.throws(() => plan({ aliasOf: "sky" }), /circular/);
  assert.throws(() => plan({ aliasOf: "absent" }), /missing/);
  for (const key of ["lastReadChapterUrl", "coverImageUrl", "novelHomeUrl"]) {
    assert.throws(() => plan({ [key]: "data:invalid" }), /valid HTTP/);
  }
  assert.throws(() => planLibraryEdit(state, "gone", {}), /no longer/);
  assert.deepEqual(state, before);
});
