import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { computeYearRecap } from "../src/lib/reading-recap.js";

test("Safari builds sell Plus only through the app and carry no tip link", async () => {
  const root = new URL("../", import.meta.url);
  execFileSync(process.execPath, ["scripts/build.mjs", "--target=safari"], { cwd: root, stdio: "pipe" });
  const config = await import(pathToFileURL(new URL("../dist-safari/lib/payments-config.js", import.meta.url).pathname).href + `?${Date.now()}`);
  assert.equal(config.PAYMENT_CHANNEL, "app");
  assert.equal(config.SUPPORT_URL, "");
  const background = await readFile(new URL("../dist-safari/background.js", import.meta.url), "utf8");
  assert.doesNotMatch(background, /PAYMENT_CHANNEL = "web"/);
});

test("a year recap counts only that year's reads and finds the longest daily run", () => {
  const read = (date) => ({ readAt: new Date(date).toISOString() });
  const novels = [
    { title: "A", chapterHistory: [read("2026-03-30T10:00"), read("2026-03-31T10:00"), read("2026-04-01T10:00"), read("2025-12-31T10:00")] },
    { title: "B", chapterHistory: [read("2026-04-01T22:00"), read("2026-06-01T10:00")] }
  ];
  const recap = computeYearRecap(novels, { days: { "2026-03-30": 600, "2025-12-31": 900 } }, 2026);
  assert.deepEqual(
    [recap.chapters, recap.novels, recap.readingDays, recap.longestStreak, recap.minutes, recap.busiestMonth.name, recap.topNovels[0].title],
    [5, 2, 4, 3, 10, "March", "A"]
  );
});
