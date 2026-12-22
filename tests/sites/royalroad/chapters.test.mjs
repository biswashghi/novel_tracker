import test from "node:test";
import assert from "node:assert/strict";
import { parseFeed as parseRoyalRoadFeed } from "../../../src/sites/royalroad/chapters.js";
import { newChapters } from "../../../src/lib/new-chapters.js";

// Trimmed from the live feed for fiction 81168 (2026-12): the author
// published 14.35 seconds before 14.34, and 14.33 before 14.31 and 14.32.
const BATCHED_FEED = `<rss><channel>
<item><title>CH_14.34 (564)</title><link>https://www.royalroad.com/fiction/chapter/4425624</link><pubDate>Fri, 27 Nov 2026 10:25:34 GMT</pubDate></item>
<item><title>CH_14.35 (565)</title><link>https://www.royalroad.com/fiction/chapter/4425623</link><pubDate>Fri, 27 Nov 2026 10:25:03 GMT</pubDate></item>
<item><title>CH_14.32 (562)</title><link>https://www.royalroad.com/fiction/chapter/4376916</link><pubDate>Wed, 18 Nov 2026 08:43:57 GMT</pubDate></item>
<item><title>CH_14.31 (561)</title><link>https://www.royalroad.com/fiction/chapter/4376915</link><pubDate>Wed, 18 Nov 2026 08:43:47 GMT</pubDate></item>
<item><title>CH_14.33 (563)</title><link>https://www.royalroad.com/fiction/chapter/4376913</link><pubDate>Wed, 18 Nov 2026 08:43:29 GMT</pubDate></item>
<item><title>CH_14.30 (560)</title><link>https://www.royalroad.com/fiction/chapter/4334447</link><pubDate>Tue, 10 Nov 2026 17:07:01 GMT</pubDate></item>
</channel></rss>`;

test("a batch published out of order counts only the chapters not yet read", () => {
  const chapters = parseRoyalRoadFeed(BATCHED_FEED);
  const entry = { keys: chapters.map((chapter) => chapter.key), recent: chapters, latest: chapters.at(-1) };
  const id = { "14.30": 4334447, "14.31": 4376915, "14.32": 4376916, "14.33": 4376913, "14.34": 4425624, "14.35": 4425623 };
  const readThrough = (...labels) => ({
    id: "naruto",
    status: "active",
    novelHomeUrl: "https://www.royalroad.com/fiction/81168/naruto",
    lastReadChapterUrl: `https://www.royalroad.com/fiction/81168/naruto/chapter/${id[labels.at(-1)]}/ch`,
    lastReadChapterLabel: `CH_${labels.at(-1)}`,
    chapterHistory: labels.map((label) => ({ url: `https://www.royalroad.com/fiction/81168/naruto/chapter/${id[label]}/ch` })),
    updatedAt: "2026-12-01T00:00:00.000Z"
  });

  assert.equal(newChapters(readThrough("14.30", "14.31", "14.32", "14.33", "14.34", "14.35"), entry), null);
  const behind = newChapters(readThrough("14.30", "14.31", "14.32", "14.33"), entry);
  assert.equal(behind.count, 2);
  assert.equal(behind.next.label, "CH_14.34 (564)");
  assert.equal(newChapters(readThrough("14.34"), entry).next.label, "CH_14.35 (565)", "tracking started inside the batch");
  assert.equal(newChapters(readThrough("14.35"), entry), null, "the earlier chapter was posted last");
  assert.equal(behind.latest.label, "CH_14.34 (564)");
  assert.equal(newChapters(readThrough("14.30", "14.31", "14.32"), entry).count, 3, "14.33 came out before 14.31 but is unread");
  assert.equal(newChapters(readThrough("14.30", "14.32", "14.33", "14.34", "14.35"), entry), null, "a skipped chapter is not new once caught up");
  assert.equal(newChapters(readThrough("14.30", "14.31", "14.32", "14.33", "14.34"), entry).count, 1, "14.35 came out first but is past the bookmark");
});
