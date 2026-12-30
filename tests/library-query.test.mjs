import test from "node:test";
import assert from "node:assert/strict";
import { queryLibrary, paginateLibrary } from "../src/lib/library-query.js";
import { readingWorks } from "../src/lib/linked-novels.js";
import { materializeNovels } from "../src/lib/sync-core.js";
import { sampleShelf } from "./fixtures/library-parity.js";

test("filter on one source, preserve stable ties, then slice after sorting", () => {
  const works = readingWorks(materializeNovels(sampleShelf()));
  const original = structuredClone(works);
  const ids = (opts) => queryLibrary(works, opts).map(({ id }) => id);
  assert.deepEqual(ids({ status: "active", q: "mirror" }), []);
  assert.deepEqual(ids({ status: "paused", q: "mirror" }), ["orchard"]);
  assert.deepEqual(ids({ status: "paused", tag: "Summer" }), []);
  assert.deepEqual(ids({ q: "DAFFODILS", tag: "Garden" }), ["orchard"]);
  assert.deepEqual(ids({ sort: "rating" }).slice(0, 2), ["river", "orchard"]);
  assert.deepEqual(ids({ sort: "bogus" }), ids({ sort: "updated" }));
  const matches = queryLibrary(works, { sort: "added" });
  assert.deepEqual(paginateLibrary(matches, "bad", 5).items, matches.slice(0, 5));
  assert.deepEqual(paginateLibrary(matches, 9, 5).items, matches.slice(5));
  assert.deepEqual(paginateLibrary([], 0, 5), { page: 1, pages: 1, count: 0, items: [] });
  assert.deepEqual(works, original);
});
