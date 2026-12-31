import test from "node:test";
import assert from "node:assert/strict";
import { remapReadingTime, pruneReadingTime, addReadingTime, estimateMinutes, readingSecondsThisWeek } from "../src/lib/reading-time.js";

const at = (day) => new Date(2026, 11, day, 21, 0);

test("reading time adds up per day and per novel, and forgets days past the window", () => {
  let record = addReadingTime({ days: { "2025-01-01": 900 } }, { novelId: "n", url: "c1", seconds: 300, now: at(10) });
  record = addReadingTime(record, { novelId: "n", url: "c1", seconds: 5000, now: at(10) });
  record = addReadingTime(record, { novelId: "n", url: "c2", seconds: 120, now: at(12) });
  assert.deepEqual(record.days, { "2026-12-10": 900, "2026-12-12": 120 }, "a report is capped at ten minutes, and 2025 is gone");
  assert.deepEqual(record.novels.n, { seconds: 1020, chapters: [{ url: "c1", seconds: 900 }, { url: "c2", seconds: 120 }] }, "a chapter read twice counts once for the pace");
});

test("the week is the last seven days, and an estimate needs a pace from a few chapters", () => {
  let record = {};
  for (const [day, url] of [[3, "c1"], [6, "c2"], [12, "c3"]]) record = addReadingTime(record, { novelId: "n", url, seconds: 600, now: at(day) });
  assert.equal(readingSecondsThisWeek(record, at(12)), 1200);
  assert.equal(estimateMinutes(record, "n", 4), 40);
  assert.equal(estimateMinutes(addReadingTime({}, { novelId: "n", url: "c1", seconds: 600, now: at(1) }), "n", 4), null);
});

test("pace uses only the most recent 50 distinct chapters, keeping lifetime and weekly totals", () => {
  let record = {};
  const read = (url, seconds) => {
    record = addReadingTime(record, { novelId: "n", url, seconds, now: at(12) });
  };
  for (let index = 1; index <= 100; index++) read("c" + index, 300);
  assert.equal(estimateMinutes(record, "n", 1), 5);
  read("c51", 300);
  read("c101", 600);
  assert.equal(estimateMinutes(record, "n", 50), 260, "c51 is refreshed and c52 is evicted");
  assert.equal(record.novels.n.chapters.length, 50);
  assert.equal(record.novels.n.seconds, 30900);
  assert.equal(readingSecondsThisWeek(record, at(12)), 30900);
});

test("URL-only test builds keep totals and restart the pace sample", () => {
  const old = { novels: { n: { seconds: 1800, chapters: ["a", "b", "c"] } } };
  assert.equal(estimateMinutes(old, "n", 1), null);
  const record = addReadingTime(old, { novelId: "n", url: "d", seconds: 60 });
  assert.equal(record.novels.n.seconds, 1860);
  assert.deepEqual(record.novels.n.chapters, [{ url: "d", seconds: 60 }]);
});

test("pruning chapter URLs after the restore window leaves daily totals and retained books intact", () => {
  const record = ["active", "restorable", "gone"].reduce((value, novelId) =>
    addReadingTime(value, { novelId, url: "chapter", seconds: 60, now: at(12) }), {});
  const remaining = pruneReadingTime(record, [{ id: "active" }, { id: "restorable" }]);
  assert.deepEqual(Object.keys(remaining.novels), ["active", "restorable"]);
  assert.deepEqual(remaining.days, record.days);
});

test("a reread on the local ID stays recent when the cloud pace window is full", () => {
  let record = {};
  for (let i = 1; i <= 50; i++) {
    record = addReadingTime(record, { novelId: "cloud", url: "c" + i, seconds: 30 });
  }
  for (const url of ["c1", "c51"]) record = addReadingTime(record, { novelId: "local", url, seconds: 60 });
  const merged = remapReadingTime(record, [{ localNovelId: "local", canonicalNovelId: "cloud" }]);
  assert.deepEqual(merged.novels.cloud.chapters.slice(-2), [{ url: "c1", seconds: 90 }, { url: "c51", seconds: 60 }]);
  assert.equal(merged.novels.cloud.seconds, 1620);
});

test("imported IDs that match object properties retain time after sync and storage", () => {
  const local = addReadingTime({ novels: {} }, { novelId: "constructor", url: "chapter", seconds: 60 });
  const merged = remapReadingTime(local, [{ localNovelId: "constructor", canonicalNovelId: "__proto__" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(merged.novels)), {
    ["__proto__"]: { seconds: 60, chapters: [{ url: "chapter", seconds: 60 }] }
  });
});

test("canonical ID merges preserve pace samples exactly once", () => {
  const original = ["local", "cloud"].reduce((record, novelId) =>
    addReadingTime(record, { novelId, url: "chapter", seconds: 60, now: at(12) }), {});
  const mappings = [{ localNovelId: "local", canonicalNovelId: "cloud" }];
  const merged = remapReadingTime(original, mappings);
  assert.deepEqual(merged.novels, { cloud: { seconds: 120, chapters: [{ url: "chapter", seconds: 120 }] } });
  assert.equal(remapReadingTime(merged, mappings), merged);
  assert.deepEqual(merged.days, original.days);
});
