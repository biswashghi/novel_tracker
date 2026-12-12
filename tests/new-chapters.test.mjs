import test from "node:test";
import assert from "node:assert/strict";
import {
  chaptersToAnnounce,
  CHECK_INTERVAL_MS,
  checkNewChapters,
  newChapters
} from "../src/lib/new-chapters.js";
import { parseChapterIndex as parseAo3Index } from "../src/sites/archiveofourown/site.js";
import { parseFeed as parseRoyalRoadFeed } from "../src/sites/royalroad/site.js";
import { parseParts as parseWattpadParts } from "../src/sites/wattpad/site.js";
import { parseNovelPage as parseWuxiaworldNovel } from "../src/sites/wuxiaworld/site.js";

// Trimmed from live responses (2026-12).
const ROYAL_ROAD_FEED = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Mother of Learning</title>
<item><title>Chapter 109 - Rock &amp; Roll</title><link>https://www.royalroad.com/fiction/chapter/1269041</link><pubDate>Thu, 02 Feb 2023 10:00:00 GMT</pubDate></item>
<item><title>Chapter 108 - Ending</title><link>https://www.royalroad.com/fiction/chapter/1269000</link><pubDate>Wed, 01 Feb 2023 10:00:00 GMT</pubDate></item>
</channel></rss>`;
const AO3_INDEX = `<ol class="chapter index group" role="navigation">
  <li><a href="/works/10057010/chapters/22409387">1. Summer, 1971: St Edmund&#39;s</a> <span class="datetime">(2017-03-02)</span></li>
  <li><a href="/works/10057010/chapters/22422629">2. First Year: The Hogwarts Express</a> <span class="datetime">(2017-03-03)</span></li>
  <li><a href="/works/10057010/chapters/22443824">3. First Year: The Sorting</a> <span class="datetime">(2017-03-04)</span></li>
</ol>`;
const WATTPAD_PARTS = JSON.stringify({
  parts: [
    { id: 705401241, title: "Chapter XCVIII - Full Circle", url: "https://www.wattpad.com/705401241-empire-of-ashes-chapter-xcviii-full-circle", createDate: "2019-03-11T00:21:54Z" },
    { id: 706107538, title: "Epilogue", url: "https://www.wattpad.com/706107538-empire-of-ashes-epilogue", createDate: "2019-03-16T23:18:41Z" }
  ]
});

const WUXIAWORLD_PAGE = `<script>self.__next_f.push([1,"..."])</script><script>{"novel":{"latestChapter":{"entityId":90517,"name":"Postscript {\\"finale\\"}","slug":"rge-chapter-2089","number":{"units":2089,"nanos":0},"publishedAt":{"seconds":1578619734,"nanos":931695000}},"chapterCount":{"value":2094}}}</script>`;

test("each source's response reads as chapters, oldest first", () => {
  assert.deepEqual(parseWuxiaworldNovel(WUXIAWORLD_PAGE, "renegade-immortal"), [{
    key: "rge-chapter-2089",
    url: "https://www.wuxiaworld.com/novel/renegade-immortal/rge-chapter-2089",
    label: "Postscript {\"finale\"}",
    publishedAt: "2020-01-10T01:28:54.000Z"
  }]);
  assert.deepEqual(parseRoyalRoadFeed(ROYAL_ROAD_FEED).map(({ key, label }) => [key, label]), [
    ["1269000", "Chapter 108 - Ending"],
    ["1269041", "Chapter 109 - Rock & Roll"]
  ]);
  assert.deepEqual(parseAo3Index(AO3_INDEX).at(0), {
    key: "22409387",
    url: "https://archiveofourown.org/works/10057010/chapters/22409387",
    label: "1. Summer, 1971: St Edmund's",
    publishedAt: "2017-03-02T00:00:00.000Z"
  });
  assert.deepEqual(parseWattpadParts(WATTPAD_PARTS).map((part) => part.key), ["705401241", "706107538"]);
  assert.deepEqual(parseWattpadParts("<html>rate limited</html>"), []);
});

const ao3Novel = {
  id: "ao3",
  status: "active",
  novelHomeUrl: "https://archiveofourown.org/works/10057010",
  lastReadChapterUrl: "https://archiveofourown.org/works/10057010/chapters/22409387",
  updatedAt: "2017-03-02T12:00:00.000Z"
};
const entryFrom = (chapters) => ({ keys: chapters.map((chapter) => chapter.key), latest: chapters.at(-1) });

test("new chapters are counted from the bookmark's place, then its number, then the date", () => {
  assert.equal(newChapters(ao3Novel, entryFrom(parseAo3Index(AO3_INDEX))).count, 2);
  assert.equal(newChapters({ ...ao3Novel, lastReadChapterUrl: "https://archiveofourown.org/works/10057010/chapters/22443824" }, entryFrom(parseAo3Index(AO3_INDEX))), null);

  // Further back than Royal Road's ten-post feed.
  const royalRoad = {
    id: "rr",
    status: "active",
    novelHomeUrl: "https://www.royalroad.com/fiction/21220/mother-of-learning",
    lastReadChapterUrl: "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/1000/chapter-100",
    lastReadOrdinal: { chapter: 100 },
    updatedAt: "2023-01-01T00:00:00.000Z"
  };
  const feed = entryFrom(parseRoyalRoadFeed(ROYAL_ROAD_FEED));
  assert.equal(newChapters(royalRoad, feed).count, 9);
  assert.deepEqual(newChapters({ ...royalRoad, lastReadOrdinal: null }, feed).count, null, "newer than the last read, count unknown");
  assert.equal(newChapters({ ...royalRoad, lastReadOrdinal: null, updatedAt: "2023-03-01T00:00:00.000Z" }, feed), null);
});

function response(status, body = "", headers = {}) {
  return { status, ok: status >= 200 && status < 300, text: async () => body, headers: { get: (name) => headers[name] ?? null } };
}

const royalRoadNovels = Array.from({ length: 6 }, (_, index) => ({
  id: `rr-${index}`,
  status: "active",
  novelHomeUrl: `https://www.royalroad.com/fiction/${100 + index}/novel`,
  lastReadChapterUrl: `https://www.royalroad.com/fiction/${100 + index}/novel/chapter/1/one`
}));

test("a pass checks a few novels per site and leaves each alone until its interval", async () => {
  const requested = [];
  const fetchImpl = async (url, options) => {
    requested.push([url, options.headers]);
    return url.includes("archiveofourown") ? response(200, AO3_INDEX) : response(200, ROYAL_ROAD_FEED, { etag: "\"v1\"" });
  };
  const novels = [...royalRoadNovels, ao3Novel, { ...ao3Novel, id: "done", status: "completed" }];
  const now = Date.UTC(2026, 0, 1);
  const first = await checkNewChapters({ novels, now, fetchImpl, wait: async () => {} });
  assert.equal(requested.filter(([url]) => url.includes("royalroad")).length, 4);
  assert.equal(requested.filter(([url]) => url.includes("archiveofourown")).length, 1, "completed novels are not checked");

  requested.length = 0;
  await checkNewChapters({ novels, cache: first, now: now + 60_000, fetchImpl, wait: async () => {} });
  assert.deepEqual(requested.map(([url]) => url).sort(), [
    "https://www.royalroad.com/fiction/syndication/104",
    "https://www.royalroad.com/fiction/syndication/105"
  ]);

  requested.length = 0;
  await checkNewChapters({ novels: royalRoadNovels.slice(0, 1), cache: first, now: now + CHECK_INTERVAL_MS, fetchImpl: async (url, options) => {
    requested.push([url, options.headers]);
    return response(304);
  }, wait: async () => {} });
  assert.equal(requested[0][1]["if-none-match"], "\"v1\"");
});

test("a site that refuses is backed off and then retried", async () => {
  const now = Date.UTC(2026, 0, 1);
  let calls = 0;
  const refused = await checkNewChapters({ novels: royalRoadNovels, now, fetchImpl: async () => {
    calls += 1;
    return response(429);
  }, wait: async () => {} });
  assert.equal(calls, 1, "the first refusal stops the site for this pass");

  calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return response(200, ROYAL_ROAD_FEED);
  };
  await checkNewChapters({ novels: royalRoadNovels, cache: refused, now: now + 60_000, fetchImpl, wait: async () => {} });
  assert.equal(calls, 0);
  const retried = await checkNewChapters({ novels: royalRoadNovels, cache: refused, now: now + 16 * 60_000, fetchImpl, wait: async () => {} });
  assert.equal(calls, 4);
  assert.deepEqual(retried.hosts["royalroad.com"], {});
});

test("only a newly published chapter past the bookmark is announced", () => {
  const chapters = parseAo3Index(AO3_INDEX);
  const before = { novels: { ao3: entryFrom(chapters.slice(0, 2)) } };
  const after = { novels: { ao3: entryFrom(chapters) } };
  assert.deepEqual(chaptersToAnnounce([ao3Novel], {}, after), [], "a first check announces nothing");
  assert.equal(chaptersToAnnounce([ao3Novel], before, after)[0].count, 2);
  assert.deepEqual(chaptersToAnnounce([ao3Novel], after, after), []);
  const caughtUp = { ...ao3Novel, lastReadChapterUrl: chapters.at(-1).url };
  assert.deepEqual(chaptersToAnnounce([caughtUp], before, after), []);
});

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
    chapterHistory: labels.map((label) => ({ url: `https://www.royalroad.com/fiction/81168/naruto/chapter/${id[label]}/ch` })),
    updatedAt: "2026-12-01T00:00:00.000Z"
  });

  assert.equal(newChapters(readThrough("14.30", "14.31", "14.32", "14.33", "14.34", "14.35"), entry), null);
  const behind = newChapters(readThrough("14.30", "14.31", "14.32", "14.33"), entry);
  assert.equal(behind.count, 2);
  assert.equal(behind.latest.label, "CH_14.34 (564)");
  assert.equal(newChapters(readThrough("14.30", "14.31", "14.32"), entry).count, 3, "14.33 came out before 14.31 but is unread");
});
