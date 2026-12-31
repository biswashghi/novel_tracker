import test from "node:test";
import assert from "node:assert/strict";
import {
  chaptersToAnnounce,
  CHECK_INTERVAL_MS,
  checkNewChapters,
  countCardsWithNewChapters,
  groupNewChapters,
  newChapters
} from "../src/lib/new-chapters.js";
import { parseChapterIndex as parseAo3Index } from "../src/sites/archiveofourown/chapters.js";
import { parseFeed as parseRoyalRoadFeed } from "../src/sites/royalroad/chapters.js";
import { parseParts as parseWattpadParts } from "../src/sites/wattpad/chapters.js";
import { parseNovelPage as parseWuxiaworldNovel } from "../src/sites/wuxiaworld/chapters.js";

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
  const ao3 = parseAo3Index(AO3_INDEX);
  const ao3Entry = { ...entryFrom(ao3), recent: ao3 };
  const unread = newChapters(ao3Novel, ao3Entry);
  assert.equal(unread.count, 2);
  assert.equal(unread.next.url, ao3[1].url, "the pill starts at the next unread, not the newest");
  assert.equal(newChapters({ ...ao3Novel, lastReadChapterUrl: ao3[2].url }, ao3Entry), null);
  assert.equal(newChapters({ ...ao3Novel, chapterHistory: [{ url: ao3[2].url }] }, ao3Entry), null, "rereading chapter 1 after finishing");
  const sinceCheck = { ...ao3Novel, lastReadChapterUrl: "https://archiveofourown.org/works/10057010/chapters/22450000", lastReadOrdinal: { chapter: 4 }, chapterHistory: [{ url: ao3[1].url }] };
  assert.equal(newChapters(sinceCheck, ao3Entry), null, "read past the cached list since the last check");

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
  const behindFeed = newChapters(royalRoad, feed);
  assert.equal(behindFeed.count, 9);
  assert.equal(behindFeed.next.url, royalRoad.lastReadChapterUrl, "the feed can't reach chapter 101, so continue from the bookmark");
  const arc = [{ key: "1269100", url: "https://www.royalroad.com/fiction/chapter/1269100", label: "Chapter 1 - Arc Two", publishedAt: "2023-02-09T10:00:00.000Z" }];
  const restarted = { keys: [...feed.keys, arc[0].key], recent: [...parseRoyalRoadFeed(ROYAL_ROAD_FEED), ...arc], latest: arc[0] };
  const caughtUp = { ...royalRoad, lastReadChapterUrl: "https://www.royalroad.com/fiction/chapter/1269041", lastReadOrdinal: { chapter: 109 } };
  assert.equal(newChapters(caughtUp, restarted).count, 1, "a new arc restarting its numbering is still new");
  assert.deepEqual(newChapters({ ...royalRoad, lastReadOrdinal: null }, feed).count, null, "newer than the last read, count unknown");
  assert.equal(newChapters({ ...royalRoad, lastReadOrdinal: null, updatedAt: "2023-03-01T00:00:00.000Z" }, feed), null);
});

function response(status, body = "", headers = {}) {
  return new Response(status === 304 ? null : body, { status, headers });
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

test("chapter checks survive a storage round trip for an imported __proto__ ID", async () => {
  const book = { ...ao3Novel, id: "__proto__" };
  const cache = await checkNewChapters({ novels: [book], fetchImpl: () => response(200, AO3_INDEX) });
  const saved = JSON.parse(JSON.stringify(cache));
  assert.equal(saved.novels[book.id].latest.key, "22443824");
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

test("an unread release inserted before the last feed item is announced once", () => {
  const url = (n) => "https://www.royalroad.com/fiction/chapter/" + n;
  const novel = { ...royalRoadNovels[0], lastReadChapterUrl: url(34), lastReadChapterLabel: "Chapter 34", chapterHistory: [{ url: url(33) }] };
  const cache = (...numbers) => {
    const recent = numbers.map((n) => ({ key: String(n), url: url(n), label: "Chapter " + n }));
    return { novels: { [novel.id]: { keys: numbers.map(String), recent, latest: recent.at(-1) } } };
  };
  const next = cache(33, 35, 34);
  assert.equal(chaptersToAnnounce([novel], cache(33, 34), next)[0]?.latest.url, url(35));
  assert.deepEqual(chaptersToAnnounce([novel], next, cache(33, 34, 35)), []);
});

// One work read on two sites: the root caught up to 50, the linked copy left at 10.
const linkedUrl = (fiction, n) => `https://www.royalroad.com/fiction/${fiction}/book/chapter/${n}`;
const linkedRecord = (id, fiction, bookmark, extra = {}) => ({
  id, status: "active", ...extra,
  novelHomeUrl: `https://www.royalroad.com/fiction/${fiction}/book`,
  lastReadChapterUrl: linkedUrl(fiction, bookmark),
  lastReadOrdinal: { chapter: bookmark },
  updatedAt: "2026-01-01T00:00:00.000Z"
});
const root = linkedRecord("a", 1, 50);
const linked = linkedRecord("b", 2, 10, { aliasOf: "a" });
const feed = (fiction, from, to) => {
  const recent = Array.from({ length: to - from + 1 }, (_, i) => ({ key: String(from + i), url: linkedUrl(fiction, from + i), label: `Chapter ${from + i}` }));
  return { keys: recent.map(({ key }) => key), recent, latest: recent.at(-1) };
};

test("a linked site shows on the card only once it is past everything read on the work", () => {
  const status = (entries) => groupNewChapters([root, linked], (novel) => newChapters(novel, entries[novel.id]));
  const ahead = status({ a: feed(1, 48, 50), b: feed(2, 48, 51) });
  assert.equal(ahead.source.id, "b");
  assert.equal(ahead.count, null, "a stale bookmark's count is not the reader's");
  assert.equal(ahead.latest.url, linkedUrl(2, 51));
  assert.equal(status({ a: feed(1, 48, 50), b: feed(2, 45, 50) }), null, "chapters read on the root's site");
  const rootBehind = [linkedRecord("a", 1, 40), linkedRecord("b", 2, 50, { aliasOf: "a" })];
  const behind = (to) => groupNewChapters(rootBehind, (novel) => newChapters(novel, novel.id === "a" ? feed(1, 38, to) : null));
  assert.equal(behind(50), null, "the card's own site clears once read that far elsewhere");
  assert.equal(behind(52).count, null, "its count no longer matches what was read");
  assert.equal(behind(52).next.url, linkedUrl(1, 51));
  assert.equal(status({ b: feed(2, 48, 52) }).next.url, linkedUrl(2, 51), "a short linked feed starts past the root bookmark");
  assert.equal(countCardsWithNewChapters([root, linked], (novel) => newChapters(novel, feed(novel === root ? 1 : 2, 48, 51))), 1);
});

test("one release on two linked sites is announced once", () => {
  const before = { novels: { a: feed(1, 48, 50), b: feed(2, 48, 50) } };
  const both = { novels: { a: feed(1, 48, 51), b: feed(2, 48, 51) } };
  assert.deepEqual(chaptersToAnnounce([{ ...root, status: "dropped" }, linked], before, both), []);
  assert.equal(newChapters(root, { ...both.novels.a, sourceUrl: "https://example.org/old-work" }), null);
  assert.deepEqual(chaptersToAnnounce([root, linked], before, both).map(({ novel, count }) => [novel.id, count]), [["a", 1]]);
  const later = { novels: { a: feed(1, 48, 51), b: feed(2, 48, 50) } };
  assert.deepEqual(chaptersToAnnounce([root, linked], later, both), [], "the second site to publish it stays quiet");
});

test("dropping a work stops checks on its linked sites and hides what was found", async () => {
  const found = (novel) => newChapters(novel, feed(novel.id === "a" ? 1 : 2, 48, 52));
  assert.equal(countCardsWithNewChapters([{ ...root, status: "dropped" }, linked], found), 0);
  assert.equal(countCardsWithNewChapters([{ ...root, status: "completed" }, linked], found), 0);
  let calls = 0;
  await checkNewChapters({
    novels: [{ ...root, status: "dropped" }, linked], now: Date.UTC(2026, 0, 1), wait: async () => {},
    fetchImpl: async () => { calls += 1; return response(200, ROYAL_ROAD_FEED); }
  });
  assert.equal(calls, 0);
});
