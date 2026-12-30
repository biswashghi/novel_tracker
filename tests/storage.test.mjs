import test from "node:test";
import assert from "node:assert/strict";
import { browserStorage } from "./fixtures/browser-storage.js";
import { useLocalLibrary } from "./fixtures/library.js";
import { applyMutationBatch, createSyncState, materializeNovels } from "../src/lib/sync-core.js";
import { chaptersRead } from "../src/lib/library-sort.js";
import { exportNovelsJson, importNovelsJson } from "../src/lib/backup.js";
import * as fields from "../src/lib/library-fields.js";
import { normalizeUrl } from "../src/lib/novel-matching.js";
import {
  autoUpdateNovelProgress, deleteNovel, getLibraryView, getNovels, getSyncState, linkNovel, markAccountSynced,
  MAX_NOTES_LENGTH, normalizeNotes, normalizeRating, normalizeTags, prepareSyncForAccount, restoreNovel, saveSyncState, updateNovel, upsertNovel
} from "../src/lib/storage.js";

useLocalLibrary();

for (const [input, expected] of [
  ["javascript:alert(1)", ""],
  ["data:text/html,unsafe", ""],
  ["https://example.test/chapter#section", "https://example.test/chapter"]
]) {
  test("stored URL normalization — " + input, () => assert.equal(normalizeUrl(input), expected));
}

test("storage keeps its public field normalization exports", () => {
  assert.equal(normalizeRating, fields.normalizeRating);
  assert.equal(normalizeTags, fields.normalizeTags);
  assert.equal(normalizeNotes, fields.normalizeNotes);
  assert.equal(MAX_NOTES_LENGTH, fields.MAX_NOTES_LENGTH);
});

test("upsertNovel and updateNovel persist tags, notes, and rating", async () => {
  await upsertNovel({
    title: "The Long Road",
    sourceSite: "royalroad.com",
    novelHomeUrl: "https://www.royalroad.com/fiction/1/the-long-road",
    lastReadChapterUrl: "https://www.royalroad.com/fiction/1/the-long-road/chapter/1/one",
    lastReadChapterLabel: "Chapter 1",
    status: "active",
    tags: ["Fantasy", "Slow Burn"],
    notes: "Great worldbuilding.",
    rating: 4
  });

  let [novel] = await getNovels();
  assert.deepEqual(novel.tags, ["Fantasy", "Slow Burn"]);
  assert.equal(novel.notes, "Great worldbuilding.");
  assert.equal(novel.rating, 4);

  await updateNovel(novel.id, { rating: 5, tags: "Fantasy, Adventure" });

  [novel] = await getNovels();
  assert.deepEqual(novel.tags, ["Fantasy", "Adventure"]);
  assert.equal(novel.rating, 5);
  // Notes were not part of the patch, so the previous value is retained.
  assert.equal(novel.notes, "Great worldbuilding.");
});

test("legacy local data is queued for first cloud sync", async () => {
  globalThis.localStorage.setItem("novel-tracker:novels", JSON.stringify([{
    id: "legacy-novel",
    title: "Legacy Novel",
    sourceSite: "example.test",
    lastReadChapterUrl: "https://example.test/chapter-1",
    lastReadChapterLabel: "Chapter 1",
    updatedAt: "2026-01-01T00:00:00.000Z"
  }]));
  const state = await getSyncState();
  assert.ok(state.pendingMutations.length >= 1);
});

const localNovel = {
  title: "Local Novel",
  sourceSite: "example.test",
  lastReadChapterUrl: "https://example.test/chapter-1",
  lastReadChapterLabel: "Chapter 1"
};

test("linking long IDs preserves the delete clock and uses distinct server-sized receipts", async () => {
  const saved = await upsertNovel(localNovel);
  await deleteNovel(saved.id);
  const before = await getSyncState();
  const linked = await prepareSyncForAccount("x".repeat(200));
  assert.deepEqual(linked.novels, before.novels);
  assert.deepEqual(linked.pendingMutations.at(-1).clock, before.novels[saved.id].deletedAt);
  const ids = linked.pendingMutations.map(({ mutationId }) => mutationId);
  assert.ok(ids.every((id) => id.length <= 200));
  assert.equal(new Set(ids).size, ids.length);
});

test("switching back to a remembered account with an unchanged library queues nothing", async () => {
  await upsertNovel(localNovel);
  let state = await getSyncState();
  state.pendingMutations = [];
  state.syncAccountSubject = "google-user";
  state.cursor = "17";
  await markAccountSynced(state);

  await prepareSyncForAccount("apple-user");
  state = await getSyncState();
  state.pendingMutations = [];
  state.cursor = "3";
  await markAccountSynced(state);

  const back = await prepareSyncForAccount("google-user");
  assert.equal(back.syncAccountSubject, "google-user");
  assert.equal(back.cursor, "17", "resumes from the account's own cursor");
  assert.deepEqual(back.pendingMutations, [], "nothing to upload when the library is unchanged");
});

test("re-linking an account queues content-derived ids so unchanged novels dedupe server-side", async () => {
  await upsertNovel(localNovel);
  let state = await getSyncState();
  state.pendingMutations = [];
  state.syncAccountSubject = "";
  await saveSyncState(state);

  const first = await prepareSyncForAccount("google-user");
  assert.deepEqual(first.novels, state.novels, "linking must not re-date local edits");
  const firstIds = first.pendingMutations.map((item) => item.mutationId);
  assert.ok(firstIds.every((id) => id.startsWith("link:google-user:")));

  state = await getSyncState();
  state.pendingMutations = [];
  await saveSyncState(state);
  await prepareSyncForAccount("apple-user");
  await upsertNovel({
    title: "Second Novel",
    sourceSite: "example.test",
    lastReadChapterUrl: "https://example.test/other/chapter-1",
    lastReadChapterLabel: "Chapter 1"
  });
  state = await getSyncState();
  state.pendingMutations = [];
  await saveSyncState(state);

  const again = await prepareSyncForAccount("google-user");
  const againIds = again.pendingMutations.map((item) => item.mutationId);
  for (const id of firstIds) assert.ok(againIds.includes(id), `unchanged novel keeps id ${id}`);
  assert.equal(againIds.length, firstIds.length + 2, "only the novel added meanwhile and its read are new");
});

test("switching accounts keeps the date of every read", async () => {
  const home = "https://example.test/dated";
  const chapterHistory = ["2026-01-15T12:00:00.000Z", "2026-02-15T12:00:00.000Z", "2026-03-15T12:00:00.000Z"].map((readAt, index) => ({
    url: `${home}/chapter-${index + 1}`,
    label: `Chapter ${index + 1}`,
    readAt
  }));
  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{ title: "Dated", sourceSite: "example.test", novelHomeUrl: home, lastReadChapterUrl: chapterHistory.at(-1).url, chapterHistory }]
  }));
  const synced = await getSyncState();
  synced.pendingMutations = [];
  synced.syncAccountSubject = "google-user";
  await saveSyncState(synced);

  const { pendingMutations } = await prepareSyncForAccount("apple-user");
  const [novel] = materializeNovels(applyMutationBatch(createSyncState({ deviceId: "server" }), pendingMutations));
  assert.deepEqual(novel.chapterHistory.map((read) => read.readAt), chapterHistory.map((read) => read.readAt));
  assert.equal(novel.lastReadChapterUrl, chapterHistory.at(-1).url);
});

test("re-linking an account carries fields and event keys from newer clients", async () => {
  await upsertNovel(localNovel);
  const state = await getSyncState();
  const novel = Object.values(state.novels)[0];
  novel.fields.readingMode = { value: "scroll", clock: { wallMs: 1, logical: 0, actorId: "newer" }, serverSequence: 3, mutationId: "m" };
  Object.values(novel.chapterHistory)[0].ordinal = { chapter: 1 };
  state.pendingMutations = [];
  state.syncAccountSubject = "old-account";
  await saveSyncState(state);

  const switched = await prepareSyncForAccount("new-account");
  const create = switched.pendingMutations.find((item) => item.type === "novel.create");
  const checkpoint = switched.pendingMutations.find((item) => item.type === "checkpoint.record");
  assert.equal(create.payload.readingMode, "scroll");
  assert.deepEqual(checkpoint.payload.event.ordinal, { chapter: 1 });
});

test("a library in the old single key moves to one key per novel", async () => {
  await upsertNovel({ title: "One", sourceSite: "example.test", lastReadChapterUrl: "https://example.test/one/1", lastReadChapterLabel: "Chapter 1" });
  await upsertNovel({ title: "Two", sourceSite: "example.test", lastReadChapterUrl: "https://example.test/two/1", lastReadChapterLabel: "Chapter 1" });
  const state = await getSyncState();
  globalThis.localStorage.clear();
  globalThis.localStorage.setItem("novel-tracker:sync-state", JSON.stringify(state));

  assert.deepEqual((await getNovels()).map((novel) => novel.title).sort(), ["One", "Two"]);
  assert.equal(globalThis.localStorage.getItem("novel-tracker:sync-state"), null);
  for (const id of Object.keys(state.novels)) assert.ok(globalThis.localStorage.getItem(`novel-tracker:novel:${id}`));
  assert.deepEqual((await getSyncState()).pendingMutations, state.pendingMutations);
});

test("a save rewrites only the novels that changed", async (t) => {
  await upsertNovel({ title: "Untouched", sourceSite: "example.test", lastReadChapterUrl: "https://example.test/untouched/1", lastReadChapterLabel: "Chapter 1" });
  const read = await upsertNovel({ title: "Read", sourceSite: "example.test", lastReadChapterUrl: "https://example.test/read/1", lastReadChapterLabel: "Chapter 1" });
  const writes = t.mock.method(globalThis.localStorage, "setItem");
  await updateNovel(read.id, { notes: "halfway" });
  const written = writes.mock.calls.map(({ arguments: [key] }) => key);
  assert.deepEqual(written.sort(), ["novel-tracker:library", `novel-tracker:novel:${read.id}`]);
});

test("getLibraryView lists restorable novels until restoreNovel brings them back", async () => {
  const saved = await upsertNovel({
    title: "Gone Tomorrow",
    sourceSite: "royalroad.com",
    novelHomeUrl: "https://www.royalroad.com/fiction/9/gone-tomorrow",
    lastReadChapterUrl: "https://www.royalroad.com/fiction/9/gone-tomorrow/chapter/3/three",
    lastReadChapterLabel: "Chapter 3",
    tags: ["keep"]
  });
  assert.deepEqual((await getLibraryView()).deleted, []);

  await deleteNovel(saved.id);
  assert.deepEqual(await getNovels(), []);

  const [deleted] = (await getLibraryView()).deleted;
  assert.equal(deleted.id, saved.id);
  assert.equal(deleted.title, "Gone Tomorrow");
  assert.equal(deleted.lastReadChapterLabel, "Chapter 3");
  assert.deepEqual(deleted.tags, ["keep"]);
  // Offered until a day before the 30-day tombstone could be purged.
  assert.equal(Date.parse(deleted.restoreUntil) - Date.parse(deleted.deletedAt), 29 * 24 * 60 * 60 * 1000);

  await restoreNovel(saved.id);
  assert.deepEqual((await getLibraryView()).deleted, []);
  const [restored] = await getNovels();
  assert.equal(restored.id, saved.id);
  assert.equal(restored.lastReadChapterUrl, "https://www.royalroad.com/fiction/9/gone-tomorrow/chapter/3/three");
});

test("getLibraryView times the restore window from the delete's own clock", async () => {
  const DAY = 24 * 60 * 60 * 1000;

  const recent = await upsertNovel({
    title: "Deleted Recently",
    sourceSite: "example.com",
    novelHomeUrl: "https://example.com/recent",
    lastReadChapterUrl: "https://example.com/recent/chapter-1"
  });
  const old = await upsertNovel({
    title: "Deleted Long Ago",
    sourceSite: "example.com",
    novelHomeUrl: "https://example.com/old",
    lastReadChapterUrl: "https://example.com/old/chapter-1"
  });
  await deleteNovel(recent.id);
  await deleteNovel(old.id);

  // As if the old delete had been made 29.5 days ago on another device but
  // only pulled here today: deletedAtMs (local apply time) is fresh, the
  // delete's clock is not.
  const state = await getSyncState();
  state.novels[old.id].deletedAt = { ...state.novels[old.id].deletedAt, wallMs: Date.now() - 29.5 * DAY };
  // And a tombstone for a novel this device never had any fields for.
  state.novels["ghost"] = { id: "ghost", generation: 1, lifecycle: "deleted", fields: {}, chapterHistory: {}, headCheckpointId: "", deletedAt: { wallMs: Date.now(), logical: 0, actorId: "x" }, deletedAtMs: Date.now() };
  await saveSyncState(state);

  const listed = (await getLibraryView()).deleted;
  assert.deepEqual(listed.map((novel) => novel.title), ["Deleted Recently"]);
});

test("a read past the keep limit collapses the oldest reads and keeps the chapter count", async () => {
  const home = "https://example.test/long";
  const chapters = Array.from({ length: 599 }, (_, index) => ({
    url: `${home}/chapter-${index + 1}`,
    label: `Chapter ${index + 1}`,
    readAt: new Date(Date.UTC(2020, 0, 1) + index * 60_000).toISOString()
  }));
  await importNovelsJson(JSON.stringify({
    version: 1,
    novels: [{ title: "Long", sourceSite: "example.test", novelHomeUrl: home, lastReadChapterUrl: chapters.at(-1).url, chapterHistory: chapters }]
  }));
  assert.equal((await getNovels())[0].chapterHistory.length, 599, "too few to collapse yet");

  const novel = await upsertNovel({ title: "Long", sourceSite: "example.test", novelHomeUrl: home, lastReadChapterUrl: `${home}/chapter-600`, lastReadChapterLabel: "Chapter 600" });
  assert.equal(novel.chapterHistory.length, 500);
  assert.equal(novel.chapterHistory[0].label, "Chapter 101");
  assert.equal(chaptersRead(novel), 600);

  const state = await getSyncState();
  state.pendingMutations = [];
  state.syncAccountSubject = "old-account";
  await saveSyncState(state);
  const relinked = await prepareSyncForAccount("new-account");
  assert.ok(relinked.pendingMutations.at(-1).payload.historyFloor, "the floor goes after the reads, or the server rejects it");
  assert.equal("historyFloor" in relinked.pendingMutations[0].payload, false);

  const backup = await exportNovelsJson();
  globalThis.localStorage.clear();
  await importNovelsJson(backup);
  assert.equal(chaptersRead((await getNovels())[0]), 600);
});

test("linking shows a novel under another and unlinking brings it back, never in a loop", async () => {
  const novelbin = await upsertNovel({ title: "Shadow Slave", sourceSite: "novelbin.com", novelHomeUrl: "https://novelbin.com/b/shadow-slave", lastReadChapterUrl: "https://novelbin.com/b/shadow-slave/chapter-120", lastReadChapterLabel: "Chapter 120" });
  const webnovel = await upsertNovel({ title: "Shadow Slave", sourceSite: "webnovel.com", novelHomeUrl: "https://www.webnovel.com/book/22196546206090805", lastReadChapterUrl: "https://www.webnovel.com/book/22196546206090805/60000000000000001", lastReadChapterLabel: "Chapter 118" });

  assert.equal((await linkNovel(webnovel.id, novelbin.id)).updated, true);
  assert.equal((await linkNovel(novelbin.id, webnovel.id)).updated, false, "would loop");
  assert.equal((await getNovels()).find((novel) => novel.id === webnovel.id).aliasOf, novelbin.id);

  await linkNovel(webnovel.id, "");
  assert.equal((await getNovels()).find((novel) => novel.id === webnovel.id).aliasOf, "");
});

test("simultaneous first readers preserve the legacy library and its identity", async () => {
  localStorage.setItem("novel-tracker:novels", JSON.stringify([{ ...localNovel, id: "legacy" }]));
  const [a, b] = await Promise.all([getSyncState(), getSyncState()]);
  assert.equal(a.deviceId, b.deviceId);
  assert.deepEqual(Object.keys((await getSyncState()).novels), ["legacy"]);
  assert.equal(localStorage.getItem("novel-tracker:novels"), null);
});

test("progress and a notes edit do not rewrite unrelated field clocks or rewind the bookmark", async () => {
  const home = "https://www.royalroad.com/fiction/1234/book";
  const chapter = (n) => ({ ...localNovel, sourceSite: "royalroad.com", novelHomeUrl: home,
    lastReadChapterUrl: `${home}/chapter/${n}/page`, lastReadChapterLabel: `Chapter ${n}` });
  const first = await upsertNovel({ ...chapter(1), rating: 3, notes: "Before" });
  const before = (await getSyncState()).novels[first.id];
  const second = chapter(2);
  assert.equal((await autoUpdateNovelProgress(second)).updated, true);
  const advanced = await getSyncState();
  assert.deepEqual(advanced.novels[first.id].fields.notes, before.fields.notes);
  assert.equal(advanced.pendingMutations.length, 2);
  await updateNovel(first.id, { notes: "After" }, before.headCheckpointId);
  const edited = await getSyncState();
  assert.deepEqual(edited.pendingMutations.at(-1).payload, { notes: "After" });
  assert.equal(edited.novels[first.id].headCheckpointId, advanced.novels[first.id].headCheckpointId);
  await assert.rejects(updateNovel(first.id, { lastReadChapterUrl: first.lastReadChapterUrl }, before.headCheckpointId), /bookmark moved/);
});

test("a corrected label follows its checkpoint and never creates a second read", async () => {
  const saved = await upsertNovel(localNovel);
  await updateNovel(saved.id, { lastReadChapterLabel: "Correction" });
  const [corrected] = await getNovels();
  assert.equal(corrected.lastReadChapterLabel, "Correction");
  assert.equal(corrected.chapterHistory.length, 1);
  await upsertNovel({ ...localNovel, lastReadChapterUrl: "https://example.test/chapter-2", lastReadChapterLabel: "Next" });
  assert.equal((await getNovels())[0].lastReadChapterLabel, "Next");
});

for (const [field, invalid, message] of [
  ["aliasOf", undefined, /circular link/],
  ["novelHomeUrl", "wrong", /HTTP or HTTPS/],
  ["coverImageUrl", "file:///oops", /HTTP or HTTPS/],
  ["lastReadChapterUrl", "", /HTTP or HTTPS/]
]) {
  test(`invalid ${field} rejects the whole edit without losing existing values`, async () => {
    const saved = await upsertNovel({ ...localNovel, novelHomeUrl: "https://example.test/book", coverImageUrl: "https://example.test/img" });
    const before = await getSyncState();
    await assert.rejects(updateNovel(saved.id, { notes: "Draft", [field]: invalid ?? saved.id }), message);
    assert.deepEqual(await getSyncState(), before);
  });
}

test("a restore invalidates an editor even if the bookmark did not move", async () => {
  const saved = await upsertNovel(localNovel);
  const raw = (await getSyncState()).novels[saved.id];
  await deleteNovel(saved.id);
  await restoreNovel(saved.id);
  await assert.rejects(updateNovel(saved.id, { notes: "Old draft" }, raw.headCheckpointId, raw.generation), /restored/);
  assert.equal((await getNovels())[0].notes, "");
});

for (const [name, patch, type, payload] of [
  ["title", { title: "River Edition" }, "novel.patch", { title: "River Edition" }],
  ["status", { status: "paused" }, "novel.patch", { status: "paused" }],
  ["unchanged title", { title: localNovel.title }, null, null]
]) {
  test("Safari shared empty queues stay isolated on " + name, async (t) => {
    const store = new Map();
    const original = globalThis.browser;
    globalThis.browser = { storage: browserStorage(store) };
    t.after(() => { globalThis.browser = original; });
    const book = await upsertNovel(localNovel);
    const index = store.get("novel-tracker:library");
    // Safari can decode several empty lists as references to one array.
    index.pendingMutations = index.rejectedChanges = index.recoveryChanges = [];
    await updateNovel(book.id, patch);
    const state = await getSyncState();
    const [saved] = await getNovels();
    for (const [key, value] of Object.entries(patch)) assert.equal(saved[key], value);
    assert.deepEqual(state.pendingMutations.map((change) => [change.type, change.payload]),
      type ? [[type, payload]] : []);
    assert.deepEqual(state.rejectedChanges, []);
    assert.deepEqual(state.recoveryChanges, []);
  });
}

test("previously persisted Safari queue duplicates leave pending work and genuine rejections intact", async () => {
  const book = await upsertNovel(localNovel);
  const state = await getSyncState();
  const [pending] = state.pendingMutations;
  const rejected = { mutation: { ...pending, mutationId: "rejected" }, reason: "payload-too-large" };
  state.rejectedChanges = [structuredClone(pending), rejected];
  await saveSyncState(state);
  const read = await getSyncState();
  assert.deepEqual(read.pendingMutations, [pending]);
  assert.deepEqual(read.rejectedChanges, [rejected]);
  assert.equal((await getNovels())[0].id, book.id);
});

test("a stalled first reader cannot publish an empty index after another reader migrates", async (t) => {
  const store = new Map([["novel-tracker:novels", [{ ...localNovel, id: "legacy" }]]]);
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let stalled = false;
  const { local } = browserStorage(store);
  const get = local.get;
  local.get = async (keys) => {
    if (!stalled && Array.isArray(keys) && keys.includes("novel-tracker:novels")) {
      stalled = true;
      paused.resolve();
      await resume.promise;
    }
    return get(keys);
  };
  const original = globalThis.browser;
  globalThis.browser = { storage: { local } };
  t.after(() => { globalThis.browser = original; });
  const first = getSyncState();
  await paused.promise;
  const migrated = await getSyncState();
  assert.equal(store.has("novel-tracker:novels"), false);
  resume.resolve();
  assert.equal((await first).deviceId, migrated.deviceId);
  assert.deepEqual(Object.keys((await getSyncState()).novels), ["legacy"]);
});
