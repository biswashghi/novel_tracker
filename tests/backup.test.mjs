import test from "node:test";
import assert from "node:assert/strict";
import { useLocalLibrary } from "./fixtures/library.js";
import { MAX_IMPORT_BYTES, exportNovelsJson, importNovelsJson } from "../src/lib/backup.js";
import {
  deleteNovel, getLibraryView, getNovels, getSyncState, linkNovel, prepareSyncForAccount, saveSyncState, updateNovel, upsertNovel
} from "../src/lib/storage.js";

useLocalLibrary();

const elydes = {
  sourceSite: "royalroad.com",
  novelHomeUrl: "https://www.royalroad.com/fiction/67742/elydes",
  status: "active",
  coverImageUrl: ""
};
const nextChapter = {
  ...elydes,
  title: "Chapter 384 - The Line",
  lastReadChapterLabel: "Chapter 384 - The Line",
  lastReadChapterUrl: elydes.novelHomeUrl + "/chapter/3227191/chapter-384-the-line"
};

for (const { name, chapterHistory } of [
  {
    name: "explicit history",
    chapterHistory: [{
      url: nextChapter.lastReadChapterUrl,
      label: nextChapter.lastReadChapterLabel,
      readAt: "2026-05-05T12:00:00.000Z"
    }]
  },
  { name: "bookmark only" }
]) {
  test(`import merges ${name} into a linked library without changing its sync cursor`, async () => {
    const saved = await upsertNovel({
      ...elydes,
      title: "Chapter 383 - Exhausted",
      lastReadChapterLabel: "Chapter 383 - Exhausted",
      lastReadChapterUrl: elydes.novelHomeUrl + "/chapter/3210843/chapter-383-exhausted"
    });
    const linked = await getSyncState();
    linked.pendingMutations = [];
    linked.cursor = "42";
    linked.syncAccountSubject = "reader@example.test";
    await saveSyncState(linked);

    await importNovelsJson(JSON.stringify({ version: 1, novels: [{ ...nextChapter, chapterHistory }] }));
    const state = await getSyncState();
    assert.equal(state.deviceId, linked.deviceId);
    assert.equal(state.syncAccountSubject, linked.syncAccountSubject);
    assert.equal(state.cursor, linked.cursor);
    const novels = await getNovels();
    assert.deepEqual(novels.map(({ id }) => id), [saved.id]);
    assert.deepEqual(novels[0].chapterHistory.map(({ url }) => url).sort(),
      [saved.lastReadChapterUrl, nextChapter.lastReadChapterUrl].sort());
    const exported = JSON.parse(await exportNovelsJson());
    assert.equal(exported.version, 1);
    assert.equal(exported.novels.length, 1);
  });
}

test("import and export preserve personal fields and normalize duplicate tags", async () => {
  const personal = { tags: ["Fantasy"], notes: "Recommended by a friend.", rating: 4 };
  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{ ...nextChapter, ...personal, tags: ["Fantasy", "fantasy"] }]
  }));

  const exported = JSON.parse(await exportNovelsJson());
  for (const { tags, notes, rating } of [(await getNovels())[0], exported.novels[0]]) {
    assert.deepEqual({ tags, notes, rating }, personal);
  }
});

test("import ignores entries without an identity", async () => {
  const blank = { title: "", sourceSite: "", novelHomeUrl: "", lastReadChapterUrl: "", lastReadChapterLabel: "" };
  await importNovelsJson(JSON.stringify({ version: 1, novels: [blank] }));
  assert.deepEqual(await getNovels(), []);
});

test("importNovelsJson keeps each chapter's original read time", async () => {
  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{
      title: "Old Favourite",
      sourceSite: "example.com",
      novelHomeUrl: "https://example.com/old-favourite",
      lastReadChapterUrl: "https://example.com/old-favourite/3",
      lastReadChapterLabel: "Chapter 3",
      updatedAt: "2025-05-03T10:00:00.000Z",
      chapterHistory: [
        { url: "https://example.com/old-favourite/1", label: "Chapter 1", readAt: "2025-05-01T10:00:00.000Z" },
        { url: "https://example.com/old-favourite/2", label: "Chapter 2", readAt: "2025-05-02T10:00:00.000Z" },
        { url: "https://example.com/old-favourite/3", label: "Chapter 3", readAt: "2025-05-03T10:00:00.000Z" }
      ]
    }]
  }));

  const [novel] = await getNovels();
  assert.deepEqual(novel.chapterHistory.map((entry) => entry.readAt), [
    "2025-05-01T10:00:00.000Z",
    "2025-05-02T10:00:00.000Z",
    "2025-05-03T10:00:00.000Z"
  ]);
  assert.equal(novel.updatedAt, "2025-05-03T10:00:00.000Z");
  assert.equal(novel.lastReadChapterLabel, "Chapter 3");

  // The local clock still moves forward, so the next real read sorts after them.
  const state = await getSyncState();
  assert.ok(state.clock.wallMs >= Date.parse("2025-05-03T10:00:00.000Z"));
  // One create for the fields, one checkpoint per read.
  assert.equal(state.pendingMutations.length, 4);
});

test("importNovelsJson clocks field values as a fresh edit so older server values cannot overrule them", async () => {
  const before = Date.now();

  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{
      title: "Rated In A Backup",
      sourceSite: "example.com",
      novelHomeUrl: "https://example.com/rated",
      lastReadChapterUrl: "https://example.com/rated/2",
      rating: 5,
      status: "paused",
      updatedAt: "2025-01-02T10:00:00.000Z",
      chapterHistory: [
        { id: "evt-1", url: "https://example.com/rated/1", label: "Chapter 1", readAt: "2025-01-01T10:00:00.000Z" },
        { id: "evt-2", url: "https://example.com/rated/2", label: "Chapter 2", readAt: "2025-01-02T10:00:00.000Z" }
      ]
    }]
  }));

  const state = await getSyncState();
  const [novel] = Object.values(state.novels);
  // A server register written last month (after the backup's reads) must
  // lose to the value the reader just chose to restore.
  assert.ok(novel.fields.rating.clock.wallMs >= before, "rating carries the import's clock");
  assert.ok(novel.fields.status.clock.wallMs >= before, "status carries the import's clock");
  // Reads keep their own time, and their ids, so a re-import adds nothing.
  assert.deepEqual(Object.keys(novel.chapterHistory).sort(), ["evt-1", "evt-2"]);
  assert.equal(novel.chapterHistory["evt-1"].readAt.wallMs, Date.parse("2025-01-01T10:00:00.000Z"));
});

test("importNovelsJson dates a read with an unusable timestamp at import time, not 1970", async () => {
  const before = Date.now();

  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{
      title: "Hand Edited",
      sourceSite: "example.com",
      novelHomeUrl: "https://example.com/edited",
      lastReadChapterUrl: "https://example.com/edited/1",
      updatedAt: "not a date",
      chapterHistory: [{ url: "https://example.com/edited/1", label: "Chapter 1", readAt: "sometime" }]
    }]
  }));

  const [novel] = await getNovels();
  assert.ok(Date.parse(novel.chapterHistory[0].readAt) >= before, novel.chapterHistory[0].readAt);
  assert.ok(Date.parse(novel.updatedAt) >= before, novel.updatedAt);
});

test("importing a backup keeps two same-titled works with different novel pages apart", async () => {
  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [
      {
        title: "Solo Leveling",
        sourceSite: "chikari.moe",
        novelHomeUrl: "https://chikari.moe/novels/solo-leveling",
        lastReadChapterUrl: "https://chikari.moe/novels/solo-leveling/10"
      },
      {
        title: "Solo Leveling",
        sourceSite: "chikari.moe",
        novelHomeUrl: "https://chikari.moe/series/solo-leveling",
        lastReadChapterUrl: "https://chikari.moe/series/solo-leveling/4"
      }
    ]
  }));

  assert.equal((await getNovels()).length, 2);
});

test("importing a backup does not turn unknown JSON keys into synced fields", async () => {
  await importNovelsJson(JSON.stringify([{
    title: "Imported",
    sourceSite: "example.test",
    lastReadChapterUrl: "https://example.test/imported/1",
    lastReadChapterLabel: "Chapter 1",
    sneaky: "value"
  }]));
  const state = await getSyncState();
  const fields = Object.values(state.novels)[0].fields;
  assert.equal("sneaky" in fields, false);
  assert.ok(state.pendingMutations.every((item) => !("sneaky" in item.payload)));
});

test("importing a backup keeps unsynced deletes and only applies the values it states", async () => {
  const kept = await upsertNovel({ title: "Kept", sourceSite: "royalroad.com", novelHomeUrl: "https://www.royalroad.com/fiction/111/kept", lastReadChapterUrl: "https://www.royalroad.com/fiction/111/kept/chapter/5/five", lastReadChapterLabel: "Chapter 5" });
  await updateNovel(kept.id, { status: "completed", notes: "Finished it." });
  const gone = await upsertNovel({ title: "Gone", sourceSite: "royalroad.com", novelHomeUrl: "https://www.royalroad.com/fiction/222/gone", lastReadChapterUrl: "https://www.royalroad.com/fiction/222/gone/chapter/9/nine", lastReadChapterLabel: "Chapter 9" });
  await deleteNovel(gone.id);
  const notesClock = (await getSyncState()).novels[kept.id].fields.notes.clock;

  await importNovelsJson(JSON.stringify([
    { id: gone.id, title: "Kept", novelHomeUrl: "https://www.royalroad.com/fiction/111/kept", lastReadChapterUrl: "https://www.royalroad.com/fiction/111/kept/chapter/5/five", notes: "Finished it." }
  ]));

  const state = await getSyncState();
  const novel = (await getNovels()).find((item) => item.id === kept.id);
  assert.equal(novel.status, "completed", "a backup without a status leaves it alone");
  assert.deepEqual(state.novels[kept.id].fields.notes.clock, notesClock, "an unchanged value is not re-stamped over newer edits elsewhere");
  assert.ok(state.pendingMutations.some((item) => item.type === "novel.delete" && item.novelId === gone.id), "the unsynced delete is still queued");
  assert.deepEqual((await getLibraryView()).deleted.map((item) => item.id), [gone.id]);
  assert.equal((await getNovels()).length, 1);
});

test("backup round-trip remaps forward links and preserves distinct rereads", async () => {
  const root = { title: "Root", sourceSite: "example.com", lastReadChapterUrl: "https://example.com/root/1" };
  const other = { title: "Other", sourceSite: "example.org", lastReadChapterUrl: "https://example.org/other/2" };
  const child = await upsertNovel(other);
  const parent = await upsertNovel(root);
  await linkNovel(child.id, parent.id);
  const state = await getSyncState();
  const position = { url: other.lastReadChapterUrl, fraction: 0.5, paragraph: 17 };
  const fields = state.novels[child.id].fields;
  fields.readingPosition = { ...fields.title, value: position };
  await saveSyncState(state);
  assert.deepEqual((await getNovels()).find(novel => novel.id === child.id).readingPosition, position);
  const backup = JSON.parse(await exportNovelsJson());
  const linked = backup.novels.find(novel => novel.id === child.id);
  assert.equal("readingPosition" in linked, false);
  linked.readingPosition = position; // Older backups can include a matching position.
  linked.chapterHistory.push({ ...linked.chapterHistory[0], id: "another-read", readAt: "2026-01-01T11:00:00Z" });
  globalThis.localStorage.clear();
  const local = await upsertNovel(root);
  assert.notEqual(local.id, parent.id);
  for (let repeat = 0; repeat < 2; repeat++) {
    await importNovelsJson(JSON.stringify(backup));
    const restored = (await getNovels()).find(novel => novel.id === child.id);
    assert.equal(restored.aliasOf, local.id);
    assert.equal("readingPosition" in restored, false);
    assert.equal(restored.chapterHistory.length, 2);
  }
});

test("backup links cannot create cycles or bind missing IDs", async () => {
  const row = (id, aliasOf) => ({
    id, aliasOf, title: id, sourceSite: id + ".example", lastReadChapterUrl: `https://${id}.example/story/2`
  });
  await importNovelsJson(JSON.stringify([row("one", "two"), row("two", "one"), row("three", "missing")]));
  const novels = await getNovels();
  assert.equal(novels.filter(novel => novel.aliasOf).length, 1);
  assert.equal(novels.find(novel => novel.id === "three").aliasOf, undefined);
});

test("a same-millisecond bookmark and its corrected label survive a backup round trip", async () => {
  const readAt = "2020-01-01T00:00:00Z";
  const chapterHistory = ["z", "a"].map((id) => ({ id, url: `https://example.test/${id}`, readAt }));
  await importNovelsJson(JSON.stringify([{ ...nextChapter, chapterHistory }]));
  const state = await getSyncState();
  const [raw] = Object.values(state.novels);
  raw.chapterHistory.a.readAt.logical = 1;
  raw.headCheckpointId = "a";
  await saveSyncState(state);
  await updateNovel(raw.id, { lastReadChapterLabel: "Corrected" });
  const backup = await exportNovelsJson();
  localStorage.clear();
  await importNovelsJson(backup);
  const [book] = await getNovels();
  assert.equal(book.lastReadChapterUrl, "https://example.test/a");
  assert.equal(book.lastReadChapterLabel, "Corrected");
  assert.deepEqual(book.chapterHistory.map(({ id }) => id), ["z", "a"]);
});

test("tied historical clocks never split the retained reads or undercount the floor", async () => {
  const history = Array.from({ length: 600 }, (_, index) => ({
    id: String(index), url: `https://example.test/chapter-${index}`, source: "auto", readAt: "2020-01-01T00:00:00Z"
  }));
  await importNovelsJson(JSON.stringify([{ ...nextChapter, chapterHistory: history }]));
  const backup = await exportNovelsJson();
  globalThis.localStorage.clear();
  await importNovelsJson(backup);
  const [book] = await getNovels();
  assert.equal(book.chapterHistory.length, 600);
  assert.ok(book.chapterHistory.every((read) => read.source === "auto"));
});

test("a Unicode backup above five MiB can be imported and exported again", async () => {
  const notes = "本".repeat(4000);
  const novels = Array.from({ length: 450 }, (_, index) => ({
    title: `Book ${index}`, sourceSite: `site-${index}.test`, notes
  }));
  const input = JSON.stringify(novels);
  assert.ok(Buffer.byteLength(input) > 5 * 1024 * 1024);
  await importNovelsJson(input);
  const backup = await exportNovelsJson();
  localStorage.clear();
  await importNovelsJson(backup);
  assert.equal((await getNovels()).length, novels.length);
});

test("the JSON limit counts encoded bytes, including the exact boundary", async () => {
  const base = JSON.stringify({ title: "本", novels: [] });
  const padding = MAX_IMPORT_BYTES - Buffer.byteLength(base);
  for (const delta of [-1, 0, 1]) {
    const result = importNovelsJson(base + " ".repeat(padding + delta));
    if (delta > 0) await assert.rejects(result, /24 MiB/);
    else await result;
  }
});

test("backup exposes rejected edits for manual recovery without replaying an old delete", async () => {
  const book = await upsertNovel(nextChapter);
  const state = await getSyncState();
  state.pendingMutations = [];
  state.rejectedChanges = ["novel.patch", "novel.delete", "checkpoint.record"].map((type) => ({
    reason: "stale-generation",
    mutation: { novelId: book.id, deviceId: "private-device", mutationId: "private-receipt",
      type, payload: type === "novel.patch" ? { notes: "old note" } : type === "novel.delete" ? {} : {
        event: { id: "older-read", url: nextChapter.novelHomeUrl + "/chapter/1", readAt: { wallMs: 1000, actorId: "private-device" } }
      } }
  }));
  await saveSyncState(state);
  const text = await exportNovelsJson();
  assert.doesNotMatch(text, /private-device|private-receipt/);
  assert.equal(JSON.parse(text).unsyncedChanges[0].payload.notes, "old note");
  await updateNovel(book.id, { rating: 3 });
  await prepareSyncForAccount("different-account");
  const updated = await getSyncState();
  assert.deepEqual(updated.rejectedChanges, []);
  assert.ok(!updated.pendingMutations.some(({ type }) => type === "novel.delete"));
  assert.deepEqual(JSON.parse(await exportNovelsJson()).unsyncedChanges, JSON.parse(text).unsyncedChanges);
  localStorage.clear();
  await importNovelsJson(text);
  assert.equal((await getNovels())[0].notes, "");
  const roundTrip = await exportNovelsJson();
  for (let i = 0; i < 2; i++) await importNovelsJson(roundTrip, true);
  const [recovered] = await getNovels();
  assert.equal(recovered.notes, "old note");
  assert.equal(recovered.chapterHistory.length, 2);
  assert.equal(recovered.chapterHistory[0].readAt, "1970-01-01T00:00:01.000Z");
  assert.equal(JSON.parse(await exportNovelsJson()).unsyncedChanges.length, 2);
});
