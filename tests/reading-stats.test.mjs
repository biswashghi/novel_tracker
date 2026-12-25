import test from "node:test";
import assert from "node:assert/strict";
import { computeReadingHeatmap, computeReadingStats } from "../src/lib/reading-stats.js";

function novel(overrides = {}) {
  return {
    status: "active",
    chapterHistory: [],
    ...overrides
  };
}

function daysAgo(now, days) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

test("computeReadingStats counts novels by status", () => {
  const stats = computeReadingStats([
    novel({ status: "active" }),
    novel({ status: "completed" }),
    novel({ status: "completed" }),
    novel({ status: "dropped" })
  ]);

  assert.equal(stats.totalNovels, 4);
  assert.equal(stats.activeCount, 1);
  assert.equal(stats.completedCount, 2);
});

function statsForReads(offsets) {
  const now = new Date(2026, 5, 15, 12);
  const chapterHistory = offsets.map((offset) => ({ readAt: daysAgo(now, offset) }));
  return computeReadingStats([novel({ chapterHistory })], { now });
}

for (const { name, offsets, week, month } of [
  { name: "counts recent chapters", offsets: [1, 3, 10, 45], week: 2, month: 3 },
  { name: "ignores future chapters in both windows", offsets: [-2], week: 0, month: 0 }
]) {
  test(`computeReadingStats ${name}`, () => {
    const stats = statsForReads(offsets);
    assert.equal(stats.chaptersThisWeek, week);
    assert.equal(stats.chaptersThisMonth, month);
    assert.equal(stats.totalChaptersLogged, offsets.length);
  });
}

for (const { name, offsets, days } of [
  { name: "continues from yesterday before today's first read", offsets: [1, 2, 3, 5], days: 3 },
  { name: "resets after skipping yesterday", offsets: [2], days: 0 },
  { name: "counts multiple reads on one day once", offsets: [0, 0, 1], days: 2 }
]) {
  test(`the reading streak ${name}`, () => {
    assert.equal(statsForReads(offsets).streakDays, days);
  });
}

test("computeReadingStats handles an empty library", () => {
  const stats = computeReadingStats([]);
  assert.equal(stats.totalNovels, 0);
  assert.equal(stats.streakDays, 0);
  assert.equal(stats.chaptersThisWeek, 0);
});

test("computeReadingHeatmap lays out whole weeks ending with the current one", () => {
  // Wednesday 2026-09-23, local time.
  const now = new Date(2026, 8, 23, 20, 0, 0);
  const heatmap = computeReadingHeatmap([], { now, weeks: 4 });

  assert.equal(heatmap.weeks.length, 4);
  assert.ok(heatmap.weeks.every((week) => week.length === 7));
  assert.equal(heatmap.weeks[0][0].date, "2026-08-30"); // a Sunday, three weeks before this week's
  assert.equal(heatmap.weeks[3][3].date, "2026-09-23");
  assert.equal(heatmap.weeks[3][3].future, false);
  assert.equal(heatmap.weeks[3][4].future, true);
  assert.deepEqual({ max: heatmap.max, total: heatmap.total, activeDays: heatmap.activeDays }, { max: 0, total: 0, activeDays: 0 });
});

test("computeReadingHeatmap counts chapters per local day and scales levels to the busiest day", () => {
  const now = new Date(2026, 8, 23, 20, 0, 0);
  const at = (day, hour) => new Date(2026, 8, day, hour, 0, 0).toISOString();
  const heatmap = computeReadingHeatmap([
    novel({ chapterHistory: [{ readAt: at(23, 9) }, { readAt: at(23, 21) }, { readAt: at(21, 8) }] }),
    novel({ chapterHistory: [{ readAt: at(23, 12) }, { readAt: at(23, 13) }, { readAt: at(20, 23) }] }),
    // Outside the four-week window, and in the future: both ignored.
    novel({ chapterHistory: [{ readAt: new Date(2026, 5, 1).toISOString() }, { readAt: at(25, 10) }, { readAt: "not a date" }] })
  ], { now, weeks: 4 });

  const byDate = Object.fromEntries(heatmap.weeks.flat().map((day) => [day.date, day]));
  assert.equal(byDate["2026-09-23"].count, 4);
  assert.equal(byDate["2026-09-23"].level, 4);
  assert.equal(byDate["2026-09-21"].count, 1);
  assert.equal(byDate["2026-09-21"].level, 1);
  assert.equal(byDate["2026-09-20"].count, 1);
  assert.equal(byDate["2026-09-25"].count, 0);
  assert.deepEqual({ max: heatmap.max, total: heatmap.total, activeDays: heatmap.activeDays }, { max: 4, total: 6, activeDays: 3 });
});

test("computeReadingHeatmap keeps today where daylight saving starts at midnight", () => {
  // Chile moved clocks from 00:00 to 01:00 on 2026-09-06, so that day has no
  // local midnight. Node re-reads TZ when it changes.
  const previousTz = process.env.TZ;
  process.env.TZ = "America/Santiago";
  try {
    const now = new Date(2026, 8, 24, 20, 0, 0);
    const heatmap = computeReadingHeatmap(
      [novel({ chapterHistory: [{ readAt: new Date(2026, 8, 24, 9, 0, 0).toISOString() }] })],
      { now, weeks: 4 }
    );
    const today = heatmap.weeks.flat().find((day) => day.date === "2026-09-24");
    assert.equal(today.future, false);
    assert.equal(today.count, 1);
    assert.equal(heatmap.total, 1);
    assert.equal(new Set(heatmap.weeks.flat().map((day) => day.date)).size, 28);
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("streak and week boundaries follow local calendar days across DST", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const now = new Date(2025, 2, 10, 15);
    const chapterHistory = [10, 9, 3].map((day) => ({ readAt: new Date(2025, 2, day, 20).toISOString() }));
    chapterHistory[0].readAt = new Date(2025, 2, 10, 12).toISOString();
    const stats = computeReadingStats([novel({ chapterHistory })], { now });
    assert.equal(stats.streakDays, 2);
    assert.equal(stats.chaptersThisWeek, 2);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
