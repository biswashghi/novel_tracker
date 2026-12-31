import test from "node:test";
import assert from "node:assert/strict";
import { useLocalLibrary } from "./fixtures/library.js";
import { getNovels, getSyncState, mergeSyncResult, prepareSyncForAccount, saveSyncState, updateNovel, upsertNovel } from "../src/lib/storage.js";
import { syncClient } from "./fixtures/sync.js";
import { createQueuedTask, createSerialQueue, libraryWrites, syncLibrary } from "../src/lib/sync-service.js";

useLocalLibrary();

test("a sync requested as the current pass settles still runs", async () => {
  const first = Promise.withResolvers();
  let passes = 0;
  const run = createQueuedTask(() => ++passes === 1 ? first.promise : undefined);
  const active = run();
  await Promise.resolve();
  first.resolve();
  // The task's await has resumed when this caller joins the queue.
  await Promise.resolve();
  await Promise.all([active, run()]);
  assert.equal(passes, 2);
});

for (const fails of [false, true]) {
  test(`a request queued during a ${fails ? "cancelled" : "successful"} sync schedules another pass`, async () => {
    let calls = 0;
    const firstPass = Promise.withResolvers();
    const run = createQueuedTask(async () => {
      calls += 1;
      if (calls === 1) await firstPass.promise;
    });

    const active = run();
    const queued = run();
    assert.equal(active, queued);
    if (fails) firstPass.reject(new Error("Account changed"));
    else firstPass.resolve();
    await active;
    assert.equal(calls, 2);
  });
}

test("concurrent writes keep both novels and both pending creates in submission order", async () => {
  const titles = ["Racer One", "Racer Two"];
  const novels = titles.map((title, index) => ({
    title,
    sourceSite: "example.test",
    novelHomeUrl: `https://example.test/novel-${index}`,
    lastReadChapterUrl: `https://example.test/novel-${index}/chapter-1`,
    lastReadChapterLabel: "Chapter 1"
  }));
  await Promise.all(novels.map((novel) => libraryWrites(() => upsertNovel(novel))));

  const { pendingMutations } = await getSyncState();
  assert.deepEqual(pendingMutations.map(({ payload }) => payload.title), titles);
  assert.deepEqual((await getNovels()).map(({ title }) => title).sort(), titles);
});

test("the serial queue keeps running after a task rejects", async () => {
  const order = [];
  const queue = createSerialQueue();
  const failing = queue(async () => {
    order.push("first");
    throw new Error("boom");
  });
  const following = queue(async () => {
    order.push("second");
    return "ok";
  });

  await assert.rejects(failing, /boom/);
  assert.equal(await following, "ok");
  assert.deepEqual(order, ["first", "second"]);
});

test("a read recorded while sync is on the network survives sync's save", async () => {
  const home = "https://www.royalroad.com/fiction/77/during-sync";
  const chapter = (number) => ({
    title: "During Sync",
    sourceSite: "royalroad.com",
    novelHomeUrl: home,
    lastReadChapterUrl: `${home}/chapter/${number}`,
    lastReadChapterLabel: `Chapter ${number}`
  });
  const novel = await upsertNovel(chapter(1));
  const base = await getSyncState();

  // The push merged this new novel into the server's own id for it.
  const canonicalId = "server-novel";
  const result = structuredClone(base);
  result.novels = { [canonicalId]: { ...result.novels[novel.id], id: canonicalId } };
  result.pendingMutations = [];

  await upsertNovel(chapter(2));
  const merged = await mergeSyncResult(base, result, [{ localNovelId: novel.id, canonicalNovelId: canonicalId }]);
  await saveSyncState(merged);

  const novels = await getNovels();
  assert.deepEqual(novels.map((item) => [item.id, item.lastReadChapterLabel]), [[canonicalId, "Chapter 2"]]);
  assert.ok(merged.pendingMutations.length > 0, "the read is still queued to push");
  assert.ok(merged.pendingMutations.every((item) => item.novelId === canonicalId));
});

test("a full local store stops a library merge before contacting the other account", async (t) => {
  await upsertNovel({
    title: "Original", sourceSite: "example.test", lastReadChapterUrl: "https://example.test/chapter/1",
    lastReadChapterLabel: "Chapter 1"
  });
  const state = await getSyncState();
  await saveSyncState({ ...state, syncAccountSubject: "original", cursor: "17", libraryId: "first" });
  const before = await getSyncState();
  const write = globalThis.localStorage.setItem;
  const quota = t.mock.method(globalThis.localStorage, "setItem", (key, value) => {
    if (JSON.parse(value).syncAccountSubject === "other") throw new Error("Exceeded storage quota");
    write(key, value);
  });
  const network = t.mock.fn();
  await assert.rejects(syncLibrary(syncClient(network), "other"), /quota/);
  assert.equal(network.mock.callCount(), 0);
  assert.deepEqual(await getSyncState(), before);
  quota.mock.restore();
  const linked = await prepareSyncForAccount("other");
  assert.equal(linked.syncAccountSubject, "other");
  assert.deepEqual(linked.novels, before.novels);
  assert.ok(linked.pendingMutations.some(m => m.type === "checkpoint.record"));
  assert.deepEqual(await getSyncState(), linked);
});

test("idle sync confirms the account after exactly one pass through all pages", async () => {
  const calls = [];
  const client = syncClient(async (url, options) => {
    const cursor = new URL(url).searchParams.get("cursor");
    calls.push([options.method ?? "GET", cursor]);
    return Response.json({ mutations: [], cursor: cursor ? "2" : "1", hasMore: !cursor });
  });
  await syncLibrary(client, "idle");
  assert.deepEqual(calls, [["GET", ""], ["GET", "1"]]);
  assert.equal((await getSyncState()).syncAccounts.idle.cursor, "2");
  calls.length = 0;
  await syncLibrary(client, "idle");
  assert.deepEqual(calls, [["GET", "2"]]);
});

test("a save during an idle pull is pushed and confirmed before sync finishes", async () => {
  const calls = [];
  await syncLibrary({
    async pull(state) {
      calls.push("pull");
      if (calls.length === 1) {
        await libraryWrites(() => upsertNovel({
          title: "In flight", novelHomeUrl: "https://example.test/book",
          lastReadChapterUrl: "https://example.test/book/1", lastReadChapterLabel: "One"
        }));
      }
      return { state: { ...state, cursor: String(calls.length) } };
    },
    async push(state) {
      calls.push("push");
      assert.ok(state.pendingMutations.length);
      return { state: { ...state, pendingMutations: [], cursor: "2" } };
    }
  }, "busy");
  assert.deepEqual(calls, ["pull", "push", "pull"]);
  assert.equal((await getSyncState()).syncAccounts.busy.cursor, "3");
  assert.equal((await getNovels())[0].title, "In flight");
});

for (const phase of ["pull", "push"]) {
  test(`a changed session aborts a late ${phase} before its cursor is committed`, async () => {
    await upsertNovel({ title: "Local", lastReadChapterUrl: "https://example.org/local" });
    let active = true;
    const client = {
      async pull(state) {
        if (phase === "push") return { state };
        active = false;
        return { state: { ...state, cursor: "wrong-account" } };
      },
      async push(state) {
        active = false;
        return { current: true, state: { ...state, cursor: "wrong-account", pendingMutations: [] } };
      }
    };
    await assert.rejects(syncLibrary(client, "first", () => {
      if (!active) throw new Error("Account changed");
    }), /Account changed/);
    assert.notEqual((await getSyncState()).cursor, "wrong-account");
    assert.ok((await getSyncState()).pendingMutations.length);
  });
}

test("a long note stays local with its reads until corrected, while a valid book still syncs", async () => {
  const notes = "本".repeat(4000);
  const saved = await upsertNovel({ title: "Long", lastReadChapterUrl: "https://test.example/1", notes });
  await upsertNovel({ title: "Other", lastReadChapterUrl: "https://other.example/2" });
  const sent = [];
  let repair = false;
  const client = syncClient(async (_url, options) => {
    if (!options.body) {
      if (repair) {
        repair = false;
        await libraryWrites(() => updateNovel(saved.id, { notes: "Short" }));
      }
      return Response.json({ mutations: [], cursor: "1" });
    }
    const { mutations } = JSON.parse(options.body);
    sent.push(...mutations);
    return Response.json({ acknowledgedMutationIds: mutations.map((item) => item.mutationId) });
  });
  await syncLibrary(client, "reader");
  assert.ok(sent.length && sent.every((item) => item.novelId !== saved.id));
  assert.equal((await getNovels()).find((item) => item.id === saved.id).notes, notes);
  assert.equal((await getSyncState()).rejectedChanges.length, 2);
  assert.equal((await getSyncState()).syncAccounts?.reader, undefined);
  repair = true;
  await syncLibrary(client, "reader");
  assert.ok(sent.some((item) => item.novelId === saved.id && item.type === "novel.create" && item.payload.notes === "Short"));
  assert.deepEqual((await getSyncState()).rejectedChanges, []);
});

test("a reset from a nonzero cursor repopulates the server from the linked library", async () => {
  await upsertNovel({ title: "Book", lastReadChapterUrl: "https://test.example/1" });
  const state = await getSyncState();
  await saveSyncState({ ...state, syncAccountSubject: "reader", cursor: "16", pendingMutations: [] });
  const pushes = [];
  const client = syncClient(async (_url, { body }) => {
    if (!body) return Response.json({ mutations: [], cursor: "0" });
    const { mutations } = JSON.parse(body);
    pushes.push(...mutations);
    return Response.json({ acknowledgedMutationIds: mutations.map(({ mutationId }) => mutationId), cursor: "2" });
  });
  await syncLibrary(client, "reader");
  assert.deepEqual(pushes.map((item) => item.type), ["novel.create", "checkpoint.record"]);
});

for (const phase of ["push", "confirmation"]) {
  test(`a save during ${phase} remains queued without a false retry error`, async () => {
    const book = await upsertNovel({ title: "Read", lastReadChapterUrl: "https://test.example/1" });
    const save = () => libraryWrites(() => updateNovel(book.id, { notes: "Just saved" }));
    let pulls = 0;
    const batches = [];
    const client = {
      async pull(state) {
        if (++pulls === 2 && phase === "confirmation") await save();
        return { state };
      },
      async push(state) {
        batches.push(state.pendingMutations);
        if (batches.length === 1 && phase === "push") await save();
        return { current: phase === "push", state: { ...state, pendingMutations: [] } };
      }
    };
    await syncLibrary(client, "reader");
    const pending = await getSyncState();
    assert.equal(pending.syncAccounts?.reader, undefined);
    assert.deepEqual(pending.pendingMutations.map((m) => m.payload.notes), ["Just saved"]);
    await syncLibrary(client, "reader");
    assert.deepEqual(batches[1], pending.pendingMutations);
    assert.deepEqual((await getSyncState()).pendingMutations, []);
  });
}

for (const failure of ["reset", "missing acknowledgement"]) {
  test(`a ${failure} during push confirmation keeps the library queued for retry`, async () => {
    await upsertNovel({ title: "Retry", lastReadChapterUrl: "https://test.example/1" });
    let pulls = 0;
    const client = {
      async pull(state) { return { state, reset: ++pulls === 2 && failure === "reset" }; },
      async push(state) {
        return { state: failure === "reset" ? { ...state, pendingMutations: [] } : state, novelIdMappings: [] };
      }
    };
    await assert.rejects(syncLibrary(client, "reader"), /retry/i);
    const state = await getSyncState();
    assert.equal(state.syncAccounts?.reader, undefined);
    assert.deepEqual(state.pendingMutations.map((item) => item.type), ["novel.create", "checkpoint.record"]);
  });
}
