import assert from "node:assert/strict";
import { scenarios } from "./fixtures/compatibility/scenarios.js";
import { connect } from "./fixtures/compatibility/transport.js";
import { exportNovelsJson, importNovelsJson } from "../src/lib/backup.js";
import { releaseMatrix, releaseSources } from "./fixtures/compatibility/releases.js";
import { after } from "node:test";
import { createLocalMutation, createSyncState } from "../src/lib/sync-core.js";
import { deleteSyncData } from "../server/delete-sync-data.js";
import { databaseTest } from "./fixtures/database.js";
import { useLocalLibrary, localLibraryStorage } from "./fixtures/library.js";

const source = releaseSources(after);
const base = process.env.NOVEL_COMPATIBILITY_BASE || "HEAD";
const enabled = Boolean(process.env.CATALOG_TEST_DATABASE_URL);
if (!enabled && (process.env.NOVEL_COMPATIBILITY_BASE || process.env.GITHUB_EVENT_NAME === "pull_request")) {
  throw new Error("The PR gate requires CATALOG_TEST_DATABASE_URL for sync compatibility");
}

useLocalLibrary();

const pairs = enabled ? releaseMatrix(base) : [["current", "current"]];
for (const [client, server] of pairs) {
  const prefix = "API v1 · " + client + " client → " + server + " server · ";
  for (const scenario of scenarios) {
    if (scenario.candidate === "server" && server !== "current") continue;
    if (scenario.candidate === "client" && client !== "current") continue;
    databaseTest(prefix + scenario.name, (pool, t) => exerciseSync(pool, t, client, server, scenario));
  }

  if (client !== "current") {
    databaseTest(prefix + "upgrade pending reads, sync and restore a backup", async pool => {
      const previous = await import(new URL("src/lib/storage.js", source(client)));
      const book = await previous.upsertNovel({
        title: "Offline", lastReadChapterLabel: "Chapter 1", lastReadChapterUrl: "https://example.test/old/1",
        tags: ["Fantasy"], notes: "before the upgrade", rating: 4
      });
      const { lib, sync, cloud } = await connect(pool, source("current"), source(server));
      const verify = books => {
        assert.equal(books.length, 1);
        const [item] = books;
        assert.equal(item.title, "Offline");
        assert.deepEqual(item.tags, ["Fantasy"]);
        assert.equal(item.rating, 4);
        assert.equal(item.notes, "before the upgrade");
        assert.deepEqual(item.chapterHistory.map(read => read.url), ["https://example.test/old/1"]);
      };
      assert.equal((await lib.getNovels())[0].id, book.id);
      verify(await lib.getNovels());
      await sync();
      verify(await cloud());
      assert.deepEqual((await lib.getSyncState()).pendingMutations, []);
      const backup = await exportNovelsJson();
      localStorage.clear();
      await importNovelsJson(backup);
      verify(await lib.getNovels());
    });
  }

  databaseTest(prefix + "an edit round-trips a field unknown to the client", async pool => {
    const { lib, sync, push, serverState } = await connect(pool, source(client), source(server));
    const incoming = createLocalMutation(createSyncState(), {
      novelId: "shared", generation: 1, type: "novel.create",
      payload: { title: "From another version", futureField: "retained" }
    });
    assert.deepEqual((await push([incoming])).acknowledgedMutationIds, [incoming.mutationId]);
    await sync();
    await lib.updateNovel("shared", { notes: "local" });
    await sync();
    for (const state of [await lib.getSyncState(), await serverState()]) {
      assert.equal(state.novels.shared.fields.futureField.value, "retained");
      assert.equal(state.novels.shared.fields.notes.value, "local");
    }
    assert.deepEqual((await lib.getSyncState()).pendingMutations, []);
  });

  databaseTest(prefix + "lost acknowledgement and paginated snapshot", async (pool) => {
    const { lib, sync, calls, subject } = await connect(pool, source(client), source(server), { replay: true });
    for (const name of ["one", "two"]) {
      await lib.upsertNovel({ title: name, lastReadChapterUrl: "https://example.test/" + name + "/1" });
    }
    await sync();
    assert.ok(calls.replays > 0);
    const records = books => books.map(book => [book.id, book.title, book.chapterHistory.length]).sort();
    const expected = records(await lib.getNovels());
    assert.deepEqual(expected.map(row => row[2]), [1, 1]);
    await pool.query("UPDATE sync_states SET log_floor_sequence = sequence WHERE subject=$1", [subject]);
    const before = calls.snapshots;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localLibraryStorage() });
    await sync();
    assert.equal(calls.snapshots - before, 2);
    assert.deepEqual(records(await lib.getNovels()), expected);
    assert.deepEqual((await lib.getSyncState()).pendingMutations, []);
  });
}

databaseTest("current client recovers from a cloud data reset after a confirmed push", async pool => {
  const { lib, sync, serverState, subject, cloud } = await connect(pool, source("current"), source("current"));
  const { id } = await lib.upsertNovel({ title: "Keep", lastReadChapterUrl: "https://example.test/book/1" });
  await sync();
  const original = await serverState();
  await deleteSyncData(pool, subject);
  assert.equal(await serverState(), undefined);
  await sync();
  assert.notEqual((await serverState()).deviceId, original.deviceId);
  assert.deepEqual((await cloud()).map(book => [book.id, book.lastReadChapterUrl]), [[id, "https://example.test/book/1"]]);
  assert.deepEqual((await lib.getSyncState()).pendingMutations, []);
});

async function exerciseSync(pool, t, client, server, scenario) {
  let time = Date.now();
  t.mock.method(Date, "now", () => ++time);
  const { lib, sync, cloud } = await connect(pool, source(client), source(server));
  const first = localStorage;
  const second = localLibraryStorage();
  const select = (value) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  const home = "https://www.royalroad.com/fiction/44001/test";
  const read = (chapter, extra) => lib.upsertNovel({
    title: "Book", sourceSite: "royalroad.com", novelHomeUrl: home,
    lastReadChapterLabel: "Chapter " + chapter, lastReadChapterUrl: home + "/chapter/" + chapter + "/title", ...extra
  });
  const undo = async (id) => {
    await lib.deleteNovel(id);
    await lib.restoreNovel(id);
  };
  const devices = { lib, read, sync, undo, first: () => select(first), second: () => select(second) };
  await scenario.seed?.(devices);
  select(first);
  const { id } = await read(1);
  await sync();
  await scenario.run({ ...devices, id }, scenario);

  const { books = 1, chapter, notes = "", rating = 0, history = chapter } = scenario.expected;
  const verify = records => {
    assert.equal(records.length, books);
    const book = records.find(item => item.id === id);
    assert.equal(book?.lastReadChapterLabel, "Chapter " + chapter);
    assert.equal(book.notes, notes);
    assert.equal(book.rating, rating);
    assert.equal(book.chapterHistory.length, history);
  };
  for (const device of [second, first, second]) {
    select(device);
    await sync();
    verify(await lib.getNovels());
    const state = await lib.getSyncState();
    assert.deepEqual(state.pendingMutations, []);
    assert.deepEqual(state.rejectedChanges || [], []);
  }
  verify(await cloud());
}

for (const existing of [false, true]) {
  databaseTest(`Undo keeps an oversized ${existing ? "patch" : "create"} recoverable after a canonical response`, async (pool) => {
    const { lib, sync, cloud } = await connect(pool, source("current"), source("current"));
    const notes = "本".repeat(4000);
    const { id } = await lib.upsertNovel({ title: "Long", lastReadChapterUrl: "https://example.test/1", notes: existing ? "" : notes });
    if (existing) {
      await sync();
      await lib.updateNovel(id, { notes });
    }
    await sync();
    assert.ok((await lib.getLibraryView()).novels[0].syncIssue);
    await lib.deleteNovel(id);
    await lib.upsertNovel({ title: "Other", lastReadChapterUrl: "https://other.test/1" });
    await sync();
    await sync();
    assert.deepEqual((await lib.getLibraryView()).novels.map((book) => book.syncIssue), [undefined]);
    assert.ok((await lib.getSyncState()).syncAccounts.reader);
    assert.equal((await cloud()).length, 1);
    await lib.restoreNovel(id);
    await sync();
    assert.equal((await lib.getNovels()).find((book) => book.id === id)?.notes, notes);
    await lib.updateNovel(id, { notes: "Short" });
    await sync();
    assert.deepEqual((await lib.getSyncState()).rejectedChanges, []);
    assert.equal((await cloud()).find((book) => book.id === id)?.notes, "Short");
  });
}
