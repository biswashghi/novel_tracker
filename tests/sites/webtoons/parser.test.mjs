import test from "node:test";
import assert from "node:assert/strict";
import site from "../../../src/sites/webtoons/site.js";
import { parseEpisodes } from "../../../src/sites/webtoons/chapters.js";
import { createRoot, extractPageMetadataFromRoot } from "../parser-harness.js";

const viewer = (host, title = 95, episode = 3) => `https://${host}/en/fantasy/test-book/ep-${episode}/viewer?title_no=${title}&episode_no=${episode}`;

test("WEBTOON reads the desktop and phone viewers as one work", () => {
  const og = { 'meta[property="og:title"]': "Test - Book - Ep. 3 - Part 2", 'meta[property="og:image"]': "https://example.org/c.jpg" };
  const desktop = extractPageMetadataFromRoot(createRoot({ selectors: { ...og, "h1.subj_episode": "Ep. 3 - Part 2", ".subj_info a.subj": "Test - Book", "#_imageList": {} } }), viewer("www.webtoons.com"));
  const phone = extractPageMetadataFromRoot(createRoot({ selectors: { ...og, "h1.h1_viewer": "Ep. 3 - Part 2", "#_viewer": {} } }),
    viewer("m.webtoons.com") + "&webtoon-platform-redirect=true");
  for (const page of [desktop, phone]) {
    assert.equal(page.title, "Test - Book", "a dash in the series title survives");
    assert.equal(page.lastReadChapterLabel, "Ep. 3 - Part 2");
    assert.equal(page.novelHomeUrl, "https://www.webtoons.com/en/fantasy/test-book/list?title_no=95");
  }
  assert.equal(site.identity.chapter(desktop.lastReadChapterUrl), site.identity.chapter(phone.lastReadChapterUrl));
});

test("WEBTOON waits for the episode's own heading before saving", () => {
  const stale = createRoot({ selectors: { 'meta[property="og:title"]': "Test Book - Ep. 2", "h1.subj_episode": "Ep. 3", "#_imageList": {} } });
  assert.equal(extractPageMetadataFromRoot(stale, viewer("www.webtoons.com")).autoProgressReady, false);
});

test("WEBTOON keeps Canvas series apart from originals with the same number", () => {
  assert.equal(site.identity.work("https://www.webtoons.com/en/canvas/test-book/list?title_no=95"), "canvas-95");
  assert.equal(site.identity.work("https://www.webtoons.com/en/fantasy/test-book/list?title_no=95"), "95");
  assert.equal(site.newChapters.publicUrl("canvas-95"), "https://m.webtoons.com/api/v1/canvas/95/episodes?pageSize=99999");
});

test("WEBTOON's episode list drops early-access episodes and refuses a partial or foreign list", () => {
  const url = site.newChapters.publicUrl("95");
  const episode = (n, released = Date.UTC(2026, 0, n), title = 95) => ({
    episodeNo: n, episodeTitle: "Ep. " + n, exposureDateMillis: released,
    viewerLink: `/en/fantasy/test-book/ep-${n}/viewer?title_no=${title}&episode_no=${n}`
  });
  const list = (episodes, nextCursor = 0) => JSON.stringify({ result: { episodeList: episodes, nextCursor } });
  const now = Date.UTC(2026, 1, 1);
  assert.deepEqual(parseEpisodes(list([episode(1), episode(2, Date.UTC(2026, 5, 1))]), url, now).map(({ key }) => key), ["1"]);
  assert.deepEqual(parseEpisodes(list([episode(1)], 30), url, now), []);
  assert.deepEqual(parseEpisodes(list([episode(1, undefined, 96)]), url, now), []);
});

for (const [title, episode, expected] of [["95-share", "3-share", "3"], [0, 3, ""], [95, 0, ""], ["12345678901", 3, ""], [95, "12345678", ""]]) {
  test(`WEBTOON parser and identity agree for title ${title}, episode ${episode}`, () => {
    const url = viewer("www.webtoons.com", title, episode);
    const page = extractPageMetadataFromRoot(createRoot({ selectors: {
      'meta[property="og:title"]': "Test Book - Ep. 3", "h1.subj_episode": "Ep. 3", "#_imageList": {}
    } }), url);
    assert.equal(site.identity.chapter(url), expected);
    assert.equal(page.novelHomeUrl?.includes("list?title_no=95") || false, Boolean(expected));
  });
}
