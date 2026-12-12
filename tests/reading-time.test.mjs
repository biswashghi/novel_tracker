import test from "node:test";
import assert from "node:assert/strict";
import { addReadingTime, estimateMinutes, readingSecondsThisWeek } from "../src/lib/reading-time.js";

const at = (day) => new Date(2026, 11, day, 21, 0);

test("reading time adds up per day and per novel, and forgets days past the window", () => {
  let record = addReadingTime({ days: { "2025-01-01": 900 } }, { novelId: "n", url: "c1", seconds: 300, now: at(10) });
  record = addReadingTime(record, { novelId: "n", url: "c1", seconds: 5000, now: at(10) });
  record = addReadingTime(record, { novelId: "n", url: "c2", seconds: 120, now: at(12) });
  assert.deepEqual(record.days, { "2026-12-10": 900, "2026-12-12": 120 }, "a report is capped at ten minutes, and 2025 is gone");
  assert.deepEqual(record.novels.n, { seconds: 1020, chapters: ["c1", "c2"] }, "a chapter read twice counts once for the pace");
});

test("the week is the last seven days, and an estimate needs a pace from a few chapters", () => {
  let record = {};
  for (const [day, url] of [[3, "c1"], [6, "c2"], [12, "c3"]]) record = addReadingTime(record, { novelId: "n", url, seconds: 600, now: at(day) });
  assert.equal(readingSecondsThisWeek(record, at(12)), 1200);
  assert.equal(estimateMinutes(record, "n", 4), 40);
  assert.equal(estimateMinutes(addReadingTime({}, { novelId: "n", url: "c1", seconds: 600, now: at(1) }), "n", 4), null);
});
