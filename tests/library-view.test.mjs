import test from "node:test";
import assert from "node:assert/strict";
import { buildLibraryView, readingHistory, selectRecentWorks } from "../src/lib/library-view.js";
import { materializeNovels } from "../src/lib/sync-core.js";
import { sampleShelf } from "./fixtures/library-parity.js";

test("recent selection excludes the whole current work and respects history scope", () => {
  const records = materializeNovels(sampleShelf());
  const original = structuredClone(records);
  const { works } = buildLibraryView(records, {});
  const linked = works.find(({ id }) => id === "orchard");
  assert.equal(linked.continueFrom.id, "mirror");
  assert.equal(linked.newChapters, null);
  assert.deepEqual(readingHistory(linked).map((item) => item.label), ["Chapter 1"]);
  assert.deepEqual(readingHistory(linked, { includeLinked: true }).map((item) => item.label), ["Chapter 3", "Chapter 1"]);
  assert.deepEqual(selectRecentWorks(records, {
    excludeId: "mirror", limit: 3, eligible: ({ status }) => ["active", "paused"].includes(status)
  }).map((item) => item.id), ["sky", "ocean", "river"]);
  assert.deepEqual(records, original);
});
