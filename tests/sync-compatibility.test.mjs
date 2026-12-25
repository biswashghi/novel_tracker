import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { pathToFileURL } from "node:url";
import { databaseTest } from "./fixtures/database.js";
import { useLocalLibrary, localLibraryStorage } from "./fixtures/library.js";

// Load the code shipped as v1.7.0 directly from Git. No network, checkout
// change or second copy of the old implementation maintained in the suite.
const release = "b6c4d3e61efc21709133b65b32f43fc1dd68cdff";
let released;
after(() => { if (released) rmSync(released, { recursive: true, force: true }); });
function source(version) {
  if (version === "current") return new URL("../", import.meta.url);
  if (!released) {
    const dir = mkdtempSync(join(tmpdir(), "novel-v1-"));
    released = pathToFileURL(dir + "/");
    const input = execFileSync("git", ["archive", release, "package.json", "src", "server"], { maxBuffer: 16 * 1024 * 1024 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input });
  }
  return released;
}

useLocalLibrary();

// Replace HTTP and authentication only. These small histories fit in one
// log page. The real client reconciles each reply from the transactional push.
async function connect(pool, clientVersion, serverVersion) {
  const client = source(clientVersion);
  const lib = await import(new URL("src/lib/storage.js", client));
  const { syncLibrary } = await import(new URL("src/lib/sync-service.js", client));
  const { SyncClient } = await import(new URL("src/lib/sync-client.js", client));
  const { materializeNovels } = await import(new URL("src/lib/sync-core.js", client));
  const { pushMutations } = await import(new URL("server/sync-push.js", source(serverVersion)));
  const subject = "reader";
  const serverState = async () => (await pool.query("SELECT state FROM sync_states WHERE subject=$1", [subject])).rows[0]?.state;
  const transport = new SyncClient({
    baseUrl: "https://api.test", getAccessToken: () => "fixture",
    async fetchImpl(url, { body }) {
      if (!body) {
        const cursor = Number(new URL(url).searchParams.get("cursor"));
        const { rows } = await pool.query(
          "SELECT sequence, mutation FROM sync_mutations WHERE subject=$1 AND sequence>$2 ORDER BY sequence", [subject, cursor]);
        return Response.json({
          cursor: String(rows.at(-1)?.sequence ?? cursor), hasMore: false,
          libraryId: serverVersion === "current" ? (await serverState())?.deviceId : undefined,
          mutations: rows.map(({ mutation }) => mutation)
        });
      }
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        const result = await pushMutations(db, subject, JSON.parse(body).mutations);
        await db.query("COMMIT");
        return Response.json(result);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      } finally {
        db.release();
      }
    }
  });
  return {
    lib,
    sync: () => syncLibrary(transport, subject),
    cloud: async () => materializeNovels(await serverState())
  };
}

const cases = ["cloud Undo", "local Undo", "offline note and read", "mixed batch", "two restores"];
for (const client of ["1.7.0", "current"]) {
  for (const server of ["1.7.0", "current"]) {
    const scenarios = [...cases];
    if (server === "current") scenarios.push("delayed delete");
    if (client === "current") scenarios.push("older personal fields", "mixed field times");
    for (const scenario of scenarios) {
      databaseTest(`v1 ${client} client → ${server} server · ${scenario}`, async (pool, t) => {
        await exerciseSync(pool, t, client, server, scenario);
      });
    }
  }
}

async function exerciseSync(pool, t, client, server, scenario) {
  let time = Date.now();
  t.mock.method(Date, "now", () => ++time);
  const { lib, sync, cloud } = await connect(pool, client, server);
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
  let chapter = 1, notes = "", rating = 0;
  const linkingFields = scenario === "older personal fields" || scenario === "mixed field times";
  if (linkingFields) {
    select(second);
    await read(1, { notes: "old", rating: 1 });
    select(first);
  }
  const { id } = await read(1);
  await sync();
  if (linkingFields) {
    notes = "new";
    rating = 5;
    await lib.updateNovel(id, { notes, rating });
    await sync();
    select(second);
    if (scenario === "mixed field times") {
      notes = "later note";
      await lib.updateNovel((await lib.getNovels())[0].id, { notes });
    }
  } else if (scenario.endsWith("Undo")) {
    if (scenario === "cloud Undo") {
      await undo(id);
      await sync();
    }
    select(second);
    const local = await read(2);
    if (scenario === "local Undo") await undo(local.id);
    chapter = 12;
    for (let n = 3; n <= chapter; n++) await read(n);
  } else if (scenario === "two restores") {
    await lib.deleteNovel(id);
    await sync();
    select(second);
    await sync();
    await lib.restoreNovel(id);
    select(first);
    await lib.restoreNovel(id);
    await sync();
    select(second);
  } else {
    select(second);
    await sync();
    if (scenario === "delayed delete") await lib.deleteNovel(id);
    else {
      chapter = 2;
      notes = "offline";
      await lib.updateNovel(id, { notes });
      await read(2);
      if (scenario === "mixed batch") {
        await lib.upsertNovel({ title: "Other", sourceSite: "other.test", lastReadChapterUrl: "https://other.test/b/1" });
      }
    }
    select(first);
    await undo(id);
    await sync();
    select(second);
  }
  const verify = (books) => {
    assert.equal(books.length, scenario === "mixed batch" ? 2 : 1);
    const book = books.find((item) => item.id === id);
    assert.equal(book?.lastReadChapterLabel, "Chapter " + chapter);
    assert.equal(book.notes, notes);
    assert.equal(book.rating, rating);
    assert.equal(book.chapterHistory.length, linkingFields ? 2 : chapter);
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
    const { lib, sync, cloud } = await connect(pool, "current", "current");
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
