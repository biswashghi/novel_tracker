import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../scripts/live-site-report.mjs";

test("live reports count the last retry and keep reader and source health separate", () => {
  const day = 86400000;
  const make = (title, statuses) => ({
    parent: { title }, results: statuses.map((status) => ({ status })),
    annotations: [{ type: "skip", description: "request blocked by HTTP 403" }]
  });
  const reader = "Example";
  const source = reader + " (source)";
  const initial = summarize([make(reader, ["failed", "passed"]), make(reader, ["failed"]), make(source, ["skipped"])], {}, day);
  assert.equal(initial[reader].passed, 1);
  assert.equal(initial[reader].failed, 1);
  assert.equal(initial[source].lastSuccess, null);
  const next = summarize([make(reader, ["skipped"]), make(source, ["passed"])], initial, day * 8);
  assert.equal(next[reader].lastSuccess, day);
  assert.equal(next[reader].stale, true);
  assert.equal(next[reader].skipped, 1);
  assert.deepEqual(next[reader].reasons, ["blocked"]);
  assert.equal(next[source].misses, 0);
  assert.equal(next[source].stale, false);
});

test("cover counts include only successful readable chapters", () => {
  const sample = (status, reader) => ({
    parent: { title: "Example" }, results: [{ status }],
    annotations: [{ type: "reader", description: reader }, { type: "cover", description: "found" }]
  });
  const rows = summarize([sample("passed", "chapter"), sample("failed", "chapter"),
    sample("skipped", "chapter"), sample("passed", "excluded")]);
  assert.equal(rows.Example.covers, 1);
});
