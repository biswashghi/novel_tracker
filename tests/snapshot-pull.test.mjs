import test from "node:test";
import assert from "node:assert/strict";
import { applyMutationBatch, createSyncState, materializeNovel, materializeNovels } from "../src/lib/sync-core.js";
import { parseSnapshotCursor, snapshotPage } from "../server/snapshot-pull.js";

const clock = (wallMs, actorId = "phone") => ({ wallMs, logical: 0, actorId });
let counter = 0;
const mutation = (novelId, type, wallMs, payload = {}, generation = 1) =>
  ({ mutationId: `m${(counter += 1)}`, deviceId: "phone", novelId, generation, clock: clock(wallMs), type, payload });
const read = (novelId, n, wallMs, generation = 1) =>
  mutation(novelId, "checkpoint.record", wallMs, { event: { id: `${novelId}-${n}`, url: `https://example.test/${novelId}/${n}`, label: `Chapter ${n}` } }, generation);

function canonicalState() {
  return applyMutationBatch(createSyncState({ deviceId: "server", now: 0 }), [
    mutation("a", "novel.create", 100, { title: "Floored", sourceSite: "example.test", readingMode: "scroll" }),
    read("a", 1, 110), read("a", 2, 120), read("a", 3, 130),
    mutation("a", "novel.patch", 140, { historyFloor: { at: clock(110), count: 1 } }),
    mutation("b", "novel.create", 200, { title: "Deleted", sourceSite: "example.test" }),
    read("b", 1, 210),
    mutation("b", "novel.delete", 220),
    mutation("c", "novel.create", 300, { title: "Restored", sourceSite: "example.test" }),
    read("c", 1, 310),
    mutation("c", "novel.delete", 320),
    mutation("c", "novel.restore", 330, { rating: 4 }),
    read("c", 2, 340, 2)
  ]);
}

// What a client does: pull pages until hasMore is false, applying each as a batch.
function pullAll(state, canonical, sequence) {
  let cursor = "";
  let next = state;
  for (let pages = 0; pages < 20; pages += 1) {
    const snapshot = parseSnapshotCursor(cursor);
    const page = snapshotPage(canonical, { sequence, afterNovelId: snapshot?.afterNovelId || "", pageSize: 2 });
    next = applyMutationBatch(next, page.mutations);
    cursor = page.cursor;
    if (!page.hasMore) return { state: next, cursor };
  }
  throw new Error("snapshot paging did not finish");
}

const shape = (state) => Object.fromEntries(Object.values(state.novels).map((novel) => [novel.id, {
  lifecycle: novel.lifecycle,
  generation: novel.generation,
  novel: materializeNovel({ ...novel, lifecycle: "active" }),
  readingMode: novel.fields.readingMode?.value
}]));

test("replaying a snapshot rebuilds the canonical library on a fresh device", () => {
  const canonical = canonicalState();
  const { state, cursor } = pullAll(createSyncState({ deviceId: "laptop", now: 0 }), canonical, 42);
  assert.deepEqual(shape(state), shape(canonical));
  assert.equal(materializeNovels(state).find((novel) => novel.id === "a").earlierChapterCount, 1);
  assert.equal(cursor, "42", "the client goes on with the log from where the state was read");
});

test("a device holding an older generation catches up through the replayed delete and restore", () => {
  const canonical = canonicalState();
  const stale = applyMutationBatch(createSyncState({ deviceId: "laptop", now: 0 }), [
    mutation("c", "novel.create", 300, { title: "Restored", sourceSite: "example.test" }),
    read("c", 1, 310)
  ]);
  const { state } = pullAll(stale, canonical, 42);
  assert.deepEqual(shape(state).c, shape(canonical).c);
});
