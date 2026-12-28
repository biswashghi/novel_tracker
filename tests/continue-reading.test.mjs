import test from "node:test";
import assert from "node:assert/strict";
import { continueReading } from "../src/lib/continue-reading.js";

const novel = (id, updatedAt, extra = {}) => ({
  id, title: id, sourceSite: "example.test", status: "active", novelHomeUrl: "", updatedAt,
  lastReadChapterUrl: `https://example.test/${id}/1`, lastReadChapterLabel: "Chapter 1", chapterHistory: [], ...extra
});

test("the widget continues works being read, at the site a linked work was last read on", () => {
  const items = continueReading([
    novel("root", "2026-01-01T00:00:00Z"),
    novel("elsewhere", "2026-03-01T00:00:00Z", { aliasOf: "root", title: "Other Title" }),
    novel("recent", "2026-02-01T00:00:00Z"),
    novel("dropped", "2026-04-01T00:00:00Z", { status: "dropped" }),
    novel("unsafe", "2026-05-01T00:00:00Z", { lastReadChapterUrl: "javascript:alert(1)" })
  ]);
  assert.deepEqual(items.map((item) => [item.id, item.url]), [
    ["root", "https://example.test/elsewhere/1"],
    ["recent", "https://example.test/recent/1"]
  ]);
  assert.deepEqual(items[0].workIds, ["root", "elsewhere"]);
  assert.deepEqual(items[0].otherTitles, ["Other Title"]);
});
