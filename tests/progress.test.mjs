import test from "node:test";
import assert from "node:assert/strict";
import { useLocalLibrary } from "./fixtures/library.js";
import { exportNovelsJson, importNovelsJson } from "../src/lib/backup.js";
import { chaptersRead } from "../src/lib/library-sort.js";
import { findCanonicalNovelId } from "../src/lib/sync-core.js";
import {
  autoUpdateNovelProgress, deleteNovel, getNovels, getSyncState, saveChapterFromPage, upsertNovel
} from "../src/lib/storage.js";
import { resumePoint } from "../src/sites/identity.js";

useLocalLibrary();

test("upsertNovel updates an existing Patreon entry when saving the next chapter manually", async () => {
  await upsertNovel({
    title: "6.9 - Rage Against the Machine [T3]",
    sourceSite: "patreon.com",
    novelHomeUrl: "https://www.patreon.com/posts/6-9-rage-against-154102223",
    lastReadChapterUrl: "https://www.patreon.com/posts/6-9-rage-against-154102223",
    lastReadChapterLabel: "6.9 - Rage Against the Machine [T3]",
    coverImageUrl: "",
    status: "active"
  });

  await upsertNovel({
    title: "6.10 - How Green Was My Valley [T3]",
    sourceSite: "patreon.com",
    novelHomeUrl: "https://www.patreon.com/posts/6-10-how-green-154340515",
    lastReadChapterUrl: "https://www.patreon.com/posts/6-10-how-green-154340515",
    lastReadChapterLabel: "6.10 - How Green Was My Valley [T3]",
    coverImageUrl: "",
    status: "active"
  });

  const novels = await getNovels();
  assert.equal(novels.length, 1);
  assert.equal(novels[0].lastReadChapterUrl, "https://www.patreon.com/posts/6-10-how-green-154340515");
  assert.equal(novels[0].title, "6.10 - How Green Was My Valley [T3]");
  assert.equal(novels[0].chapterHistory.length, 2);
});

test("autoUpdateNovelProgress skips a Patreon home page but accepts the next Patreon chapter", async () => {
  await upsertNovel({
    title: "6-9 rage against the",
    sourceSite: "patreon.com",
    novelHomeUrl: "https://www.patreon.com/c/example-author",
    lastReadChapterUrl: "https://www.patreon.com/posts/6-9-rage-against-154102223",
    lastReadChapterLabel: "6-9 rage against the",
    coverImageUrl: "https://example.com/custom.jpg",
    status: "active"
  });

  const homeResult = await autoUpdateNovelProgress({
    title: "Example Author",
    sourceSite: "patreon.com",
    novelHomeUrl: "https://www.patreon.com/c/example-author",
    lastReadChapterUrl: "https://www.patreon.com/example-author",
    lastReadChapterLabel: "Example Author home",
    coverImageUrl: ""
  });

  assert.equal(homeResult.updated, false);
  assert.equal(homeResult.reason, "not-chapter-like");

  const chapterResult = await autoUpdateNovelProgress({
    title: "6-10 how green",
    sourceSite: "patreon.com",
    novelHomeUrl: "https://www.patreon.com/c/example-author",
    lastReadChapterUrl: "https://www.patreon.com/posts/6-10-how-green-154340515",
    lastReadChapterLabel: "6-10 how green",
    coverImageUrl: ""
  });

  assert.equal(chapterResult.updated, true);
  assert.equal(chapterResult.reason, "progress-updated");

  const [novel] = await getNovels();
  assert.equal(novel.lastReadChapterUrl, "https://www.patreon.com/posts/6-10-how-green-154340515");
  assert.equal(novel.coverImageUrl, "https://example.com/custom.jpg");
  assert.equal(novel.chapterHistory.length, 2);
});

test("a Royal Road bookmark on the novel's main page follows chapters, and Continue never returns there", async () => {
  const home = "https://www.royalroad.com/fiction/21220/mother-of-learning";
  const chapter = (id) => `${home}/chapter/${id}/chapter-${id}`;
  const page = (url, label) => ({ title: "Mother of Learning", sourceSite: "royalroad.com", novelHomeUrl: home, lastReadChapterUrl: url, lastReadChapterLabel: label });

  const saved = await upsertNovel({ ...page(home, "Mother of Learning"), status: "active" });
  assert.equal(chaptersRead(saved), 0);
  const backup = await exportNovelsJson();
  globalThis.localStorage.clear();
  await importNovelsJson(backup);
  assert.equal((await getNovels())[0].lastReadChapterUrl, home);
  const followed = await autoUpdateNovelProgress(page(chapter(1), "1. Good Morning Brother"));
  assert.equal(followed.reason, "progress-updated");
  assert.equal(followed.novel.lastReadChapterUrl, chapter(1));

  await upsertNovel(page(home, "Mother of Learning"));
  await upsertNovel(page("https://www.royalroad.com/fiction/21220/mother-of-learning-renamed", "Mother of Learning"));
  const [kept] = await getNovels();
  assert.equal(kept.lastReadChapterUrl, chapter(1), "saving the main page, even under a new slug, keeps the reader's place");
  await saveChapterFromPage(page(`${home}/reviews`, "Reviews"));
  await saveChapterFromPage({ ...page(chapter(2), "Access denied"), isChapterPage: false });
  const [afterShortcut] = await getNovels();
  assert.equal(afterShortcut.lastReadChapterUrl, chapter(1));
  assert.equal(chaptersRead(afterShortcut), 1);

  // A bookmark an older build already moved to the main page.
  const legacy = {
    ...kept, lastReadChapterUrl: `${home}/`,
    chapterHistory: [...kept.chapterHistory, { url: chapter(2).replace("21220", "777") }, { url: "https://chikari.moe/novels/other/3" }]
  };
  assert.deepEqual(resumePoint(legacy), { url: chapter(1), label: "1. Good Morning Brother" });
});

test("upsertNovel keeps two novels apart when their chapter URLs share a shape", async () => {
  const first = await upsertNovel({
    title: "Shadow Slave",
    sourceSite: "novelfire.net",
    novelHomeUrl: "https://novelfire.net/book/shadow-slave",
    lastReadChapterUrl: "https://novelfire.net/book/shadow-slave/chapter-118",
    lastReadChapterLabel: "Chapter 118"
  });
  const second = await upsertNovel({
    title: "Lord of the Mysteries",
    sourceSite: "novelfire.net",
    novelHomeUrl: "https://novelfire.net/book/lord-of-the-mysteries",
    lastReadChapterUrl: "https://novelfire.net/book/lord-of-the-mysteries/chapter-21",
    lastReadChapterLabel: "Chapter 21"
  });

  assert.notEqual(second.id, first.id);
  assert.equal((await getNovels()).length, 2);

  const progress = await autoUpdateNovelProgress({
    title: "Lord of the Mysteries",
    sourceSite: "novelfire.net",
    novelHomeUrl: "https://novelfire.net/book/lord-of-the-mysteries",
    lastReadChapterUrl: "https://novelfire.net/book/lord-of-the-mysteries/chapter-22",
    lastReadChapterLabel: "Chapter 22"
  });
  assert.equal(progress.novel.id, second.id);
  const shadowSlave = (await getNovels()).find((novel) => novel.id === first.id);
  assert.equal(shadowSlave.lastReadChapterLabel, "Chapter 118");
});

test("saveChapterFromPage keeps a tracked novel's status, novel page and cover", async () => {
  const saved = await upsertNovel({
    title: "Some Novel",
    sourceSite: "example.com",
    novelHomeUrl: "https://example.com/novels/some-novel",
    lastReadChapterUrl: "https://example.com/novels/some-novel/chapter-1",
    lastReadChapterLabel: "Chapter 1",
    coverImageUrl: "https://example.com/covers/some-novel.jpg",
    status: "paused"
  });

  // What the shortcut reads from a generic chapter page: no cover, and the
  // chapter itself standing in for the novel page.
  const result = await saveChapterFromPage({
    title: "Some Novel",
    lastReadChapterUrl: "https://example.com/novels/some-novel/chapter-2",
    lastReadChapterLabel: "Chapter 2",
    novelHomeUrl: "https://example.com/novels/some-novel/chapter-2",
    coverImageUrl: ""
  });

  assert.equal(result.id, saved.id);
  assert.equal(result.lastReadChapterLabel, "Chapter 2");
  assert.equal(result.status, "paused");
  assert.equal(result.novelHomeUrl, "https://example.com/novels/some-novel");
  assert.equal(result.coverImageUrl, "https://example.com/covers/some-novel.jpg");
});

test("a chapter shared to the app keeps the time it was read and never moves a newer bookmark", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-01-04T10:00:00Z"));
  const chapter = (number) => `https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/${number}/c`;
  const shared = { title: "Mother of Learning", lastReadChapterUrl: chapter(1), lastReadChapterLabel: "1", readAt: "2026-01-02T10:00:00.000Z" };

  await saveChapterFromPage(shared);
  await saveChapterFromPage({ ...shared, lastReadChapterUrl: chapter(3), lastReadChapterLabel: "3", readAt: undefined });
  // Shared before chapter 3 was read, delivered after it, with a title typed by hand.
  const late = { ...shared, title: "mol", titleTyped: true, lastReadChapterUrl: chapter(2), lastReadChapterLabel: "2", readAt: "2026-01-03T10:00:00.000Z" };
  await saveChapterFromPage(late);

  const novels = await getNovels();
  assert.equal(novels.length, 1);
  assert.equal(novels[0].title, "Mother of Learning");
  assert.equal(novels[0].lastReadChapterUrl, chapter(3));
  assert.deepEqual(novels[0].chapterHistory.slice(0, 2).map((entry) => entry.readAt), [shared.readAt, late.readAt]);
  // What sync sends is what dates the read on other devices.
  const sent = (await getSyncState()).pendingMutations.filter((mutation) => mutation.payload.event);
  assert.deepEqual([sent[0], sent[2]].map((mutation) => mutation.clock.wallMs), [shared, late].map(({ readAt }) => Date.parse(readAt)));
});

test("a chapter shared before its novel was deleted doesn't bring it back", async (t) => {
  let now = Date.parse("2026-01-04T10:00:00Z");
  t.mock.method(Date, "now", () => now);
  const share = (readAt) => ({
    title: "Mother of Learning",
    lastReadChapterUrl: "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/2/c",
    novelHomeUrl: "https://www.royalroad.com/fiction/21220/mother-of-learning",
    lastReadChapterLabel: "2",
    readAt
  });
  const saved = await saveChapterFromPage(share("2026-01-02T10:00:00.000Z"));
  await deleteNovel(saved.id);

  const delayed = await saveChapterFromPage(share("2026-01-03T10:00:00.000Z"));
  assert.deepEqual(delayed, { updated: false, reason: "deleted" });
  assert.equal((await getNovels()).length, 0);

  now += 1;
  await saveChapterFromPage(share(new Date(now).toISOString()));
  assert.equal((await getNovels()).length, 1);
});

// A Chikari novel saved by a build that had no parser for /novels/ routes:
// the generic fallback stored the chapter URL itself as the novel page, and
// kept doing so as the reader moved on. (Real case: The Alchemist's Path to
// Eternity, ~1100 chapters, then The Academy's Weapon Replicator.)
function legacyChikariAlchemist() {
  const home = "https://chikari.moe/novels/the-alchemists-path-to-eternity";
  const history = [1098, 1099, 1100].map((n, index) => ({
    url: `${home}/${n}`,
    label: `Chapter ${n - 1}`,
    readAt: new Date(Date.UTC(2026, 7, 1 + index)).toISOString()
  }));
  return {
    title: "The Alchemist’s Path to Eternity",
    sourceSite: "chikari.moe",
    novelHomeUrl: `${home}/1100`,
    lastReadChapterUrl: `${home}/1100`,
    lastReadChapterLabel: "Chapter 1099",
    status: "active",
    chapterHistory: history,
    updatedAt: history.at(-1).readAt
  };
}

const academyChapter = (n) => ({
  title: "The Academy’s Weapon Replicator",
  sourceSite: "chikari.moe",
  novelHomeUrl: "https://chikari.moe/novels/the-academys-weapon-replicator",
  lastReadChapterUrl: `https://chikari.moe/novels/the-academys-weapon-replicator/${n}`,
  lastReadChapterLabel: `Chapter ${n - 1} (1) - The Academy's Weapon Replicator`
});

test("reading another Chikari novel never adds its chapters to an old record with no novel page", async () => {
  await importNovelsJson(JSON.stringify({ version: 1, novels: [legacyChikariAlchemist()] }));

  for (const n of [2, 3]) {
    const result = await autoUpdateNovelProgress(academyChapter(n));
    assert.equal(result.updated, false, `auto-progress on Academy ${n} must not touch Alchemist`);
  }

  // Saving Academy (shortcut or popup) makes a novel of its own.
  const saved = await saveChapterFromPage(academyChapter(3));
  const novels = await getNovels();
  assert.equal(novels.length, 2);
  const alchemist = novels.find((novel) => novel.id !== saved.id);
  assert.equal(alchemist.title, "The Alchemist’s Path to Eternity");
  assert.deepEqual(
    alchemist.chapterHistory.map((entry) => entry.url.split("/").pop()),
    ["1098", "1099", "1100"]
  );
  assert.equal(saved.title, "The Academy’s Weapon Replicator");
  assert.deepEqual(saved.chapterHistory.map((entry) => entry.url.split("/").pop()), ["3"]);
});

test("an old record with no novel page still follows its own novel's chapters", async () => {
  await importNovelsJson(JSON.stringify({ version: 1, novels: [legacyChikariAlchemist()] }));

  const result = await autoUpdateNovelProgress({
    title: "The Alchemist’s Path to Eternity",
    sourceSite: "chikari.moe",
    novelHomeUrl: "https://chikari.moe/novels/the-alchemists-path-to-eternity",
    lastReadChapterUrl: "https://chikari.moe/novels/the-alchemists-path-to-eternity/1101",
    lastReadChapterLabel: "Chapter 1100"
  });

  assert.equal(result.updated, true, result.reason);
  assert.equal(result.novel.chapterHistory.length, 4);
  // The record now carries the real novel page, so it is safe from here on.
  assert.equal(result.novel.novelHomeUrl, "https://chikari.moe/novels/the-alchemists-path-to-eternity");
});

test("an old record read through another part of the site can still pick up its novel page", async () => {
  // Saved before AO3 had a parser, through a collection URL: no novel page.
  const legacyUrl = "https://archiveofourown.org/collections/fest/works/123456/chapters/5";
  await importNovelsJson(JSON.stringify({ version: 1, novels: [{
    title: "Small Work",
    sourceSite: "archiveofourown.org",
    novelHomeUrl: legacyUrl,
    lastReadChapterUrl: legacyUrl,
    lastReadChapterLabel: "Chapter 5"
  }] }));

  const saved = await saveChapterFromPage({
    title: "Small Work",
    novelHomeUrl: "https://archiveofourown.org/works/123456",
    lastReadChapterUrl: "https://archiveofourown.org/works/123456/chapters/6",
    lastReadChapterLabel: "Chapter 6"
  });

  const novels = await getNovels();
  assert.equal(novels.length, 1);
  assert.equal(saved.lastReadChapterLabel, "Chapter 6");
});

test("canonical sync and local saves agree when a stable fiction ID changes slug", async () => {
  const record = (slug, n) => ({
    title: slug, sourceSite: "royalroad.com", novelHomeUrl: "https://royalroad.com/fiction/123/" + slug,
    lastReadChapterUrl: "https://royalroad.com/fiction/123/" + slug + "/chapter/" + n + "/title"
  });
  const first = await upsertNovel(record("old", 11));
  const payload = record("new", 12);
  assert.equal(findCanonicalNovelId(await getSyncState(), { novelId: "other", payload }), first.id);
  assert.equal((await upsertNovel(payload)).id, first.id);
  const progress = await autoUpdateNovelProgress(record("renamed", 13));
  assert.equal(progress.updated, true);
  assert.equal(progress.novel.id, first.id);
});

const manualSaves = [
  {
    title: "Scarlet Steel",
    sourceSite: "scribblehub.com",
    novelHomeUrl: "https://www.scribblehub.com/series/2291530/scarlet-steel/",
    firstUrl: "https://www.scribblehub.com/read/2291530-scarlet-steel/chapter/2470326/",
    firstLabel: "Chapter 2470326",
    nextUrl: "https://www.scribblehub.com/read/2291530-scarlet-steel/chapter/2470450/",
    nextLabel: "Chapter 2470450"
  },
  {
    title: "The Fractured Light",
    sourceSite: "creativenovels.com",
    novelHomeUrl: "https://creativenovels.com/302045/",
    firstUrl: "https://creativenovels.com/302045/chapter-1-the-boy-the-world-forgot/",
    firstLabel: "Chapter 1 — The Boy the World Forgot",
    nextUrl: "https://creativenovels.com/302045/chapter-2-the-mark-that-should-not-exist/",
    nextLabel: "Chapter 2 — The Mark That Should Not Exist"
  },
  {
    title: "I Became A Living Cheat",
    sourceSite: "lightnovelstranslations.com",
    novelHomeUrl: "https://lightnovelstranslations.com/novel/i-became-a-living-cheat/",
    firstUrl: "https://lightnovelstranslations.com/novel/i-became-a-living-cheat/chapter-364-approaching-the-seventh/",
    firstLabel: "Chapter 364: Approaching The Seventh",
    nextUrl: "https://lightnovelstranslations.com/novel/i-became-a-living-cheat/chapter-365-returning-home/",
    nextLabel: "Chapter 365: Returning Home"
  },
  {
    title: "Starting a New Life for the Discarded All-Rounder",
    sourceSite: "shintranslations.com",
    novelHomeUrl: "https://shintranslations.com",
    homeLabel: "Shin Translations",
    firstUrl: "https://shintranslations.com/starting-a-new-life-for-the-discarded-all-rounder-vol-7-chapter-26-part-3/",
    firstLabel: "Starting a New Life for the Discarded All-Rounder Vol. 7 Chapter 26 Part 3",
    nextUrl: "https://shintranslations.com/starting-a-new-life-for-the-discarded-all-rounder-vol-7-chapter-27-part-1/",
    nextLabel: "Starting a New Life for the Discarded All-Rounder Vol. 7 Chapter 27 Part 1"
  },
  {
    title: "Omniscient Reader",
    sourceSite: "chikari.moe",
    novelHomeUrl: "https://chikari.moe/series/omniscient-reader",
    firstUrl: "https://chikari.moe/series/omniscient-reader/8",
    firstLabel: "Chapter 8 Protagonist (Part 2)",
    nextUrl: "https://chikari.moe/series/omniscient-reader/9",
    nextLabel: "Chapter 9 Protagonist (Part 3)"
  },
  {
    title: "Three Days of Happiness",
    sourceSite: "chikari.moe",
    novelHomeUrl: "https://chikari.moe/novels/three-days-of-happiness",
    firstUrl: "https://chikari.moe/novels/three-days-of-happiness/1",
    firstLabel: "Chapter 1",
    nextUrl: "https://chikari.moe/novels/three-days-of-happiness/2",
    nextLabel: "Chapter 2"
  }
];

for (const scenario of manualSaves) {
  const { title, sourceSite, novelHomeUrl, firstUrl, firstLabel, nextUrl, nextLabel, homeLabel } = scenario;
  test(`manual saves keep one history and ignore the home page for ${title}`, async () => {
    const page = (lastReadChapterUrl, lastReadChapterLabel) => ({
      title, sourceSite, novelHomeUrl, lastReadChapterUrl, lastReadChapterLabel
    });
    const saved = await upsertNovel(page(firstUrl, firstLabel));
    const home = await autoUpdateNovelProgress(page(novelHomeUrl, homeLabel || title));
    assert.equal(home.updated, false);
    assert.equal((await upsertNovel(page(nextUrl, nextLabel))).id, saved.id);
    const novels = await getNovels();
    assert.equal(novels.length, 1);
    assert.equal(novels[0].lastReadChapterUrl, nextUrl);
    assert.deepEqual(novels[0].chapterHistory.map(({ url }) => url), [firstUrl, nextUrl]);
  });
}

const autoProgress = [
  {
    name: "Shin Translations record saved with the site root as its home",
    saved: {
      title: "TNG",
      sourceSite: "shintranslations.com",
      novelHomeUrl: "https://shintranslations.com",
      lastReadChapterUrl: "https://shintranslations.com/chapter/tng-vol-22-chapter-4-part-1/",
      lastReadChapterLabel: "TNG Vol. 22 Chapter 4 Part 1"
    },
    next: {
      title: "THE NEW GATE",
      novelHomeUrl: "https://shintranslations.com/series/the-new-gate-tng-toc/",
      lastReadChapterUrl: "https://shintranslations.com/chapter/tng-vol-22-chapter-4-part-2/",
      lastReadChapterLabel: "TNG Vol. 22 Chapter 4 Part 2"
    }
  },
  {
    name: "Patreon post opened with a tracking query",
    saved: {
      title: "DoF 1.6 - A New Home",
      sourceSite: "patreon.com",
      novelHomeUrl: "https://www.patreon.com/posts/dof-1-6-new-home-167109588",
      lastReadChapterUrl: "https://www.patreon.com/posts/dof-1-6-new-home-167109588",
      lastReadChapterLabel: "DoF 1.6 - A New Home"
    },
    next: {
      title: "DoF 1.7 - Buzzing",
      novelHomeUrl: "https://www.patreon.com/posts/dof-1-7-buzzing-167546160",
      lastReadChapterUrl: "https://www.patreon.com/posts/dof-1-7-buzzing-167546160?utm_source=email",
      lastReadChapterLabel: "DoF 1.7 - Buzzing"
    }
  },
  {
    name: "the same novel page with and without www.",
    saved: {
      title: "Shadow Slave",
      sourceSite: "webnovel.com",
      novelHomeUrl: "https://www.webnovel.com/book/shadow-slave_22196546206090805",
      lastReadChapterUrl: "https://www.webnovel.com/book/shadow-slave_22196546206090805/one_1",
      lastReadChapterLabel: "Chapter 1: One"
    },
    next: {
      title: "Shadow Slave (renamed on site)",
      novelHomeUrl: "https://webnovel.com/book/shadow-slave_22196546206090805/",
      lastReadChapterUrl: "https://www.webnovel.com/book/shadow-slave_22196546206090805/two_2",
      lastReadChapterLabel: "Chapter 2: Two"
    }
  },
  {
    name: "Chikari record saved with a comments heading",
    saved: { ...academyChapter(1), lastReadChapterLabel: "Comments (4)", coverImageUrl: "", status: "active" },
    next: { ...academyChapter(2), coverImageUrl: "" }
  },
  {
    name: "Wattpad parts without a shared path",
    saved: {
      title: "Empire of Ashes",
      sourceSite: "wattpad.com",
      novelHomeUrl: "https://www.wattpad.com/story/66766637-empire-of-ashes",
      lastReadChapterUrl: "https://www.wattpad.com/235603347-empire-of-ashes-preview",
      lastReadChapterLabel: "Preview"
    },
    next: {
      lastReadChapterUrl: "https://www.wattpad.com/235603690-empire-of-ashes-chapter-i-chains-and-bones",
      lastReadChapterLabel: "Chapter I - Chains and Bones"
    }
  },
  {
    name: "case differences in the novel page",
    saved: {
      title: "Some Novel",
      sourceSite: "example.com",
      novelHomeUrl: "https://example.com/Novels/Some-Novel",
      lastReadChapterUrl: "https://example.com/novels/some-novel/chapter-1",
      lastReadChapterLabel: "Chapter 1"
    },
    next: {
      novelHomeUrl: "https://example.com/novels/some-novel",
      lastReadChapterUrl: "https://example.com/novels/some-novel/chapter-2",
      lastReadChapterLabel: "Chapter 2"
    }
  }
];

for (const { name, saved, next } of autoProgress) {
  test(`auto-progress follows the same work across ${name}`, async () => {
    const stored = await upsertNovel(saved);
    const result = await autoUpdateNovelProgress({ ...saved, ...next });
    assert.equal(result.updated, true);
    assert.equal(result.reason, "progress-updated");
    assert.equal(result.novel.id, stored.id);
    assert.equal(result.novel.lastReadChapterLabel, next.lastReadChapterLabel);
    const novels = await getNovels();
    assert.equal(novels.length, 1);
    assert.equal(novels[0].lastReadChapterUrl, next.lastReadChapterUrl);
    assert.equal(novels[0].lastReadChapterLabel, next.lastReadChapterLabel);
    assert.deepEqual(novels[0].chapterHistory.map(({ url }) => url), [saved.lastReadChapterUrl, next.lastReadChapterUrl]);
  });
}

function workChapter(title, novelHomeUrl, path, number) {
  return {
    title,
    sourceSite: new URL(novelHomeUrl).hostname,
    novelHomeUrl,
    lastReadChapterUrl: `${novelHomeUrl}/${path}`,
    lastReadChapterLabel: `Chapter ${number}`
  };
}

const separateWorks = [
  {
    name: "a novel and its manhwa with the same title",
    first: { ...academyChapter(40), lastReadChapterLabel: "Chapter 39" },
    other: {
      title: "The Academy’s Weapon Replicator",
      sourceSite: "chikari.moe",
      novelHomeUrl: "https://chikari.moe/series/the-academys-weapon-replicator",
      lastReadChapterUrl: "https://chikari.moe/series/the-academys-weapon-replicator/2",
      lastReadChapterLabel: "Chapter 2"
    }
  },
  {
    name: "numeric slugs on NovelFire",
    first: workChapter("A", "https://novelfire.net/book/1000-years-in-hell", "chapter-4", 4),
    other: workChapter("B", "https://novelfire.net/book/1000-ways-to-die", "chapter-9", 9)
  },
  {
    name: "numeric slugs on Chikari",
    first: workChapter("A", "https://chikari.moe/novels/100-days-of-x", "4", 4),
    other: workChapter("B", "https://chikari.moe/novels/100-years", "9", 9)
  },
  {
    name: "a shared year in dated paths",
    first: workChapter("A", "https://example.com/2025/01/novel-a", "chapter-4", 4),
    other: workChapter("B", "https://example.com/2025/03/novel-b", "chapter-9", 9)
  }
];

for (const { name, first, other } of separateWorks) {
  test(`auto-progress and manual saves keep works separate despite ${name}`, async () => {
    const saved = await upsertNovel(first);
    assert.equal((await autoUpdateNovelProgress(other)).updated, false);
    const second = await saveChapterFromPage(other);
    assert.notEqual(second.id, saved.id);
    const novels = await getNovels();
    assert.equal(novels.length, 2);
    const original = novels.find((item) => item.id === saved.id);
    assert.equal(original.lastReadChapterLabel, first.lastReadChapterLabel);
    assert.equal(original.chapterHistory.length, 1);
  });
}
