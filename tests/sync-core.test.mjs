import test from "node:test";
import assert from "node:assert/strict";
import {
  applyMutation,
  applyMutationInPlace,
  applyMutationBatch,
  createSyncState,
  fieldCountAfter,
  libraryChecksum,
  materializeNovels,
  findCanonicalNovelId,
  materializeNovel,
  nextHistoryFloor,
  purgeExpiredTombstonesInPlace,
  TOMBSTONE_RETENTION_MS
} from "../src/lib/sync-core.js";

const deviceA = "device-a";
const deviceB = "device-b";
const baseClock = (wallMs, actorId = deviceA, logical = 0) => ({ wallMs, logical, actorId });

function mutation(overrides = {}) {
  return {
    mutationId: "mutation-1",
    deviceId: deviceA,
    novelId: "novel-1",
    generation: 1,
    clock: baseClock(100),
    type: "novel.create",
    payload: { title: "Novel", status: "active" },
    ...overrides
  };
}

test("offline checkpoint events merge as an append-only set and newest read wins", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation());
  state = applyMutationBatch(state, [
    mutation({
      mutationId: "chapter-a",
      type: "checkpoint.record",
      clock: baseClock(200, deviceA),
      payload: { event: { id: "event-a", url: "https://example.test/chapter-12", label: "Chapter 12", readAt: baseClock(200, deviceA) } }
    }),
    mutation({
      mutationId: "chapter-b",
      deviceId: deviceB,
      type: "checkpoint.record",
      clock: baseClock(300, deviceB),
      payload: { event: { id: "event-b", url: "https://example.test/chapter-2", label: "Chapter 2", readAt: baseClock(300, deviceB) } }
    })
  ]);

  const novel = materializeNovel(state.novels["novel-1"]);
  assert.equal(novel.chapterHistory.length, 2);
  assert.equal(novel.lastReadChapterLabel, "Chapter 2");
});

test("mutation retries are idempotent", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  const chapter = mutation({
    mutationId: "same-event",
    type: "novel.create",
    payload: {
      title: "Novel",
      event: { id: "event-1", url: "https://example.test/chapter-1", label: "Chapter 1", readAt: baseClock(100) }
    }
  });
  state = applyMutation(state, chapter);
  state = applyMutation(state, chapter);
  assert.equal(materializeNovel(state.novels["novel-1"]).chapterHistory.length, 1);
});

test("a tombstone suppresses stale patches until explicit restore", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation());
  state = applyMutation(state, mutation({ mutationId: "delete", type: "novel.delete", clock: baseClock(200) }));
  state = applyMutation(state, mutation({ mutationId: "stale-patch", type: "novel.patch", clock: baseClock(500, deviceB), payload: { title: "Zombie" } }));
  assert.equal(materializeNovel(state.novels["novel-1"]), null);

  state = applyMutation(state, mutation({ mutationId: "restore", type: "novel.restore", clock: baseClock(600), payload: {} }));
  assert.equal(state.novels["novel-1"].generation, 2);
  assert.equal(materializeNovel(state.novels["novel-1"]).title, "Novel");
  state = applyMutation(state, mutation({ mutationId: "old-generation", generation: 1, type: "novel.patch", clock: baseClock(700), payload: { title: "Still stale" } }));
  assert.equal(materializeNovel(state.novels["novel-1"]).title, "Novel");
});

test("field-level LWW registers preserve unrelated concurrent edits", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation());
  state = applyMutationBatch(state, [
    mutation({ mutationId: "title", type: "novel.patch", clock: baseClock(200, deviceA), payload: { title: "Renamed" } }),
    mutation({ mutationId: "status", type: "novel.patch", clock: baseClock(200, deviceB), payload: { status: "paused" } })
  ]);
  const novel = materializeNovel(state.novels["novel-1"]);
  assert.equal(novel.title, "Renamed");
  assert.equal(novel.status, "paused");
});

test("novels created before tags/notes/rating existed still materialize with safe defaults", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({ payload: { title: "Legacy Novel", status: "active" } }));
  const novel = materializeNovel(state.novels["novel-1"]);
  assert.deepEqual(novel.tags, []);
  assert.equal(novel.notes, "");
  assert.equal(novel.rating, 0);
});

test("expired tombstones are purged after the retention window", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation());
  state = applyMutation(state, mutation({ mutationId: "delete", type: "novel.delete", clock: baseClock(100) }), { now: 100 });
  purgeExpiredTombstonesInPlace(state, 100 + TOMBSTONE_RETENTION_MS);
  assert.equal(state.novels["novel-1"], undefined);
});

test("first sync maps a matching local novel to the cloud canonical id", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({
    novelId: "cloud-id",
    payload: {
      title: "The Same Novel",
      sourceSite: "royalroad.com",
      novelHomeUrl: "https://www.royalroad.com/fiction/42/the-same-novel"
    }
  }));
  const canonicalId = findCanonicalNovelId(state, mutation({
    mutationId: "local-create",
    novelId: "local-id",
    deviceId: deviceB,
    payload: {
      title: "The Same Novel",
      sourceSite: "royalroad.com",
      novelHomeUrl: "https://www.royalroad.com/fiction/42/the-same-novel"
    }
  }));
  assert.equal(canonicalId, "cloud-id");
});

test("first sync keeps a distinct local novel id when no identity matches", () => {
  const state = createSyncState({ deviceId: deviceA, now: 0 });
  assert.equal(findCanonicalNovelId(state, mutation({ novelId: "local-id" })), "local-id");
});

test("equal field clocks use server sequence and then mutation id deterministically", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  const clock = baseClock(100);
  state = applyMutation(state, mutation({ mutationId: "a", clock, serverSequence: 1, payload: { title: "First" } }));
  state = applyMutation(state, mutation({ mutationId: "b", type: "novel.patch", clock, serverSequence: 2, payload: { title: "Second" } }));
  state = applyMutation(state, mutation({ mutationId: "z", type: "novel.patch", clock, serverSequence: 2, payload: { title: "Tie winner" } }));
  assert.equal(materializeNovel(state.novels["novel-1"]).title, "Tie winner");
});

test("appliedMutations stays bounded while remaining replay-idempotent", () => {
  const checkpoints = Array.from({ length: 6000 }, (_, index) => mutation({
    mutationId: `checkpoint-${index}`,
    type: "checkpoint.record",
    clock: baseClock(1000 + index),
    payload: { event: { id: `event-${index}`, url: `https://example.test/ch-${index}`, label: `Chapter ${index}`, readAt: baseClock(1000 + index) } }
  }));
  // A first-sync pull is a batch, so exercise the batch path.
  let state = applyMutationBatch(createSyncState({ deviceId: deviceA, now: 0 }), [mutation(), ...checkpoints]);

  const appliedCount = Object.keys(state.appliedMutations).length;
  assert.ok(appliedCount <= 5000, `expected bounded appliedMutations, got ${appliedCount}`);
  assert.equal(Object.keys(state.novels["novel-1"].chapterHistory).length, 6000, "history itself is not capped");
  assert.equal(materializeNovel(state.novels["novel-1"]).lastReadChapterUrl, "https://example.test/ch-5999");

  // Replaying an evicted checkpoint is still a no-op: dedup falls back to the
  // chapterHistory event-id map, so no resurrection and no churn.
  const historyBefore = Object.keys(state.novels["novel-1"].chapterHistory).length;
  const headBefore = state.novels["novel-1"].headCheckpointId;
  state = applyMutation(state, mutation({
    mutationId: "checkpoint-0",
    type: "checkpoint.record",
    clock: baseClock(1000),
    payload: { event: { id: "event-0", url: "https://example.test/ch-0", label: "Chapter 0", readAt: baseClock(1000) } }
  }));
  assert.equal(Object.keys(state.novels["novel-1"].chapterHistory).length, historyBefore);
  assert.equal(state.novels["novel-1"].headCheckpointId, headBefore, "an old replay must not move the head");
});

test("an out-of-order checkpoint does not steal the head from a newer read", () => {
  // chooseHead tracks a running maximum instead of rescanning history; a late
  // arrival with an older clock has to lose to the incumbent.
  let state = applyMutationBatch(createSyncState({ deviceId: deviceA, now: 0 }), [mutation()]);
  const record = (id, wallMs) => mutation({
    mutationId: `m-${id}`,
    type: "checkpoint.record",
    clock: baseClock(wallMs),
    payload: { event: { id, url: `https://example.test/${id}`, label: id, readAt: baseClock(wallMs) } }
  });
  state = applyMutation(state, record("newest", 5000));
  state = applyMutation(state, record("stale", 2000));
  assert.equal(materializeNovel(state.novels["novel-1"]).lastReadChapterUrl, "https://example.test/newest");
  state = applyMutation(state, record("newer-still", 9000));
  assert.equal(materializeNovel(state.novels["novel-1"]).lastReadChapterUrl, "https://example.test/newer-still");
});

test("restoring a novel the state does not have is a no-op, not a blank novel", () => {
  const state = createSyncState({ deviceId: "device-a", now: 1000 });
  const next = applyMutation(state, {
    mutationId: "restore-ghost",
    deviceId: "device-b",
    novelId: "purged-novel",
    generation: 1,
    clock: { wallMs: 2000, logical: 0, actorId: "device-b" },
    type: "novel.restore",
    payload: {}
  });

  assert.equal(next.novels["purged-novel"], undefined);
  assert.deepEqual(materializeNovels(next), []);
  assert.equal(next.appliedMutations["restore-ghost"], true);
});

test("canonical id mapping does not merge two works that only share a title", () => {
  let state = createSyncState({ deviceId: "server", now: 1000 });
  state = applyMutation(state, {
    mutationId: "novel-create",
    deviceId: "device-a",
    novelId: "novel-x",
    generation: 1,
    clock: { wallMs: 2000, logical: 0, actorId: "device-a" },
    type: "novel.create",
    payload: {
      title: "The Academy’s Weapon Replicator",
      sourceSite: "chikari.moe",
      novelHomeUrl: "https://chikari.moe/novels/the-academys-weapon-replicator",
      lastReadChapterUrl: "https://chikari.moe/novels/the-academys-weapon-replicator/40",
      event: { id: "e1", url: "https://chikari.moe/novels/the-academys-weapon-replicator/40", label: "Chapter 39" }
    }
  });

  const manhwa = {
    mutationId: "manhwa-create",
    deviceId: "device-b",
    novelId: "manhwa-local",
    generation: 1,
    clock: { wallMs: 3000, logical: 0, actorId: "device-b" },
    type: "novel.create",
    payload: {
      title: "The Academy’s Weapon Replicator",
      sourceSite: "chikari.moe",
      novelHomeUrl: "https://chikari.moe/series/the-academys-weapon-replicator",
      lastReadChapterUrl: "https://chikari.moe/series/the-academys-weapon-replicator/2",
      event: { id: "e2", url: "https://chikari.moe/series/the-academys-weapon-replicator/2", label: "Chapter 2" }
    }
  };
  assert.equal(findCanonicalNovelId(state, manhwa), "manhwa-local");

  // The same work from another device still maps onto the existing record.
  const sameWork = {
    ...manhwa,
    novelId: "novel-local",
    payload: { ...manhwa.payload, novelHomeUrl: "https://chikari.moe/novels/the-academys-weapon-replicator", lastReadChapterUrl: "https://chikari.moe/novels/the-academys-weapon-replicator/41" }
  };
  assert.equal(findCanonicalNovelId(state, sameWork), "novel-x");
});

/* =========================================================
   FORWARD COMPATIBILITY: fields and keys from newer clients
========================================================= */

test("a field this version does not know is kept and merged by LWW", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation());
  state = applyMutationBatch(state, [
    mutation({ mutationId: "newer", type: "novel.patch", clock: baseClock(300, deviceB), payload: { chapterOrdinal: 12 } }),
    mutation({ mutationId: "older", type: "novel.patch", clock: baseClock(200, deviceA), payload: { chapterOrdinal: 9 } })
  ]);
  const register = state.novels["novel-1"].fields.chapterOrdinal;
  assert.equal(register.value, 12);
  assert.deepEqual(register.clock, baseClock(300, deviceB));
});

test("a known-field patch, as an older client sends, leaves an unknown field alone", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({ payload: { title: "Novel", status: "active", chapterOrdinal: 4 } }));
  // storage.js patches always carry the full set of known fields and nothing else.
  state = applyMutation(state, mutation({
    mutationId: "old-client-edit",
    type: "novel.patch",
    clock: baseClock(500, deviceB),
    payload: { title: "Renamed", status: "paused", tags: [], notes: "", rating: 0 }
  }));
  assert.equal(state.novels["novel-1"].fields.chapterOrdinal.value, 4);
  assert.equal(materializeNovel(state.novels["novel-1"]).title, "Renamed");
});

test("unknown fields are never materialized and do not change the library checksum", () => {
  let plain = createSyncState({ deviceId: deviceA, now: 0 });
  plain = applyMutation(plain, mutation());
  let extended = createSyncState({ deviceId: deviceA, now: 0 });
  extended = applyMutation(extended, mutation({ payload: { title: "Novel", status: "active", readingMode: "scroll" } }));
  assert.equal("readingMode" in materializeNovel(extended.novels["novel-1"]), false);
  assert.equal(libraryChecksum(extended), libraryChecksum(plain));
});

test("field names that could pollute objects or collide with structure are ignored", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  const payload = JSON.parse(
    '{"title":"Novel","__proto__":{"polluted":true},"constructor":"x","id":"other","event":null,' +
    '"chapterHistory":[],"Bad-Name":1,"UpperStart":1,"' + "a".repeat(41) + '":1}'
  );
  state = applyMutation(state, mutation({ payload }));
  assert.deepEqual(Object.keys(state.novels["novel-1"].fields), ["title"]);
  assert.equal({}.polluted, undefined);
  assert.equal(materializeNovel(state.novels["novel-1"]).id, "novel-1");
});

test("chapter events keep keys a newer client added, but never its computed ones", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({
    payload: {
      title: "Novel",
      event: {
        id: "event-1",
        url: "https://example.test/chapter-1",
        label: "Chapter 1",
        readAt: baseClock(1),
        ordinal: { chapter: 1 }
      }
    }
  }));
  const event = state.novels["novel-1"].chapterHistory["event-1"];
  assert.deepEqual(event.ordinal, { chapter: 1 });
  assert.deepEqual(event.readAt, baseClock(100), "readAt is the mutation clock, not the payload's");
  const [materialized] = materializeNovel(state.novels["novel-1"]).chapterHistory;
  assert.equal("ordinal" in materialized, false);
});

test("an unknown mutation type advances the clock but never creates or touches a novel", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({ mutationId: "future", type: "checkpoint.position", clock: baseClock(900), payload: { at: 0.5 } }));
  assert.deepEqual(state.novels, {}, "no blank novel");
  assert.equal(state.appliedMutations.future, true);
  assert.equal(state.clock.wallMs >= 900, true);
});

test("fieldCountAfter counts existing and incoming names once, and only for field-carrying types", () => {
  let state = createSyncState({ deviceId: deviceA, now: 0 });
  state = applyMutation(state, mutation({ payload: { title: "Novel", status: "active" } }));
  const novel = state.novels["novel-1"];
  assert.equal(fieldCountAfter(novel, mutation({ type: "novel.patch", payload: { title: "x", extraOne: 1, "Bad-Name": 1 } })), 3);
  assert.equal(fieldCountAfter(novel, mutation({ type: "checkpoint.record", payload: { event: {}, extraOne: 1 } })), 2);
});

function read(index, wallMs) {
  return mutation({
    mutationId: `read-${index}`,
    type: "checkpoint.record",
    clock: baseClock(wallMs),
    payload: { event: { id: `event-${index}`, url: `https://example.test/${index}`, label: `Chapter ${index}` } }
  });
}

function floorPatch(mutationId, at, count, clock) {
  return mutation({ mutationId, type: "novel.patch", clock, payload: { historyFloor: { at, count } } });
}

function threeReads() {
  return applyMutationBatch(createSyncState({ deviceId: deviceA, now: 0 }), [mutation(), read(1, 200), read(2, 300), read(3, 400)]);
}

test("a raised floor evicts older reads, and replaying one keeps it evicted", () => {
  let state = applyMutation(threeReads(), floorPatch("floor", baseClock(300), 2, baseClock(500)));
  state.appliedMutations = {};
  state = applyMutation(state, read(1, 200));
  const [novel] = materializeNovels(state);
  assert.deepEqual(novel.chapterHistory.map((event) => event.label), ["Chapter 3"]);
  assert.equal(novel.earlierChapterCount, 2);
});

test("floors converge on the highest whatever order they arrive in", () => {
  // The lower floor has the later clock, so LWW would keep it and the two orders would disagree.
  const high = floorPatch("high", baseClock(300), 2, baseClock(500, deviceA));
  const low = floorPatch("low", baseClock(200), 1, baseClock(600, deviceB));
  const one = applyMutation(applyMutation(threeReads(), high), low);
  const other = applyMutation(applyMutation(threeReads(), low), high);
  assert.deepEqual(materializeNovels(one), materializeNovels(other));
  assert.equal(materializeNovels(one)[0].earlierChapterCount, 2);
});

test("the next floor keeps the newest reads and anything read within the keep window", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 0, 1);
  const novelReadDaysAgo = (ages) => ({
    fields: {},
    chapterHistory: Object.fromEntries(ages.map((age, index) => [`e${index}`, { id: `e${index}`, readAt: baseClock(now - age * day) }]))
  });
  const dailyForTwoYears = novelReadDaysAgo(Array.from({ length: 700 }, (_, index) => 700 - index));
  assert.deepEqual(nextHistoryFloor(dailyForTwoYears, now), { at: baseClock(now - 501 * day), count: 200 });
  const twiceDailyForOneYear = novelReadDaysAgo(Array.from({ length: 700 }, (_, index) => (700 - index) / 2));
  assert.equal(nextHistoryFloor(twiceDailyForOneYear, now), null);
});

test("transaction-owned state matches sequential immutable application, including replay", () => {
  let expected = createSyncState({ deviceId: deviceA, now: 0 });
  delete expected.appliedMutations;
  const state = structuredClone(expected);
  const original = expected;
  for (const change of [
    mutation(),
    mutation({ type: "novel.patch", mutationId: "new", clock: baseClock(300), payload: { title: "New" } }),
    mutation({ type: "novel.patch", mutationId: "old", clock: baseClock(200), payload: { title: "Old" } }),
    mutation(),
    mutation({ type: "novel.delete", mutationId: "del", clock: baseClock(400), payload: {} })
  ]) {
    expected = applyMutation(expected, change, { now: 500 });
    applyMutationInPlace(state, change, { now: 500 });
    assert.deepEqual(state, expected);
  }
  assert.deepEqual(original.novels, {});
});

test("a delayed post-restore edit converges for every log page size", () => {
  const log = [
    mutation(),
    mutation({ mutationId: "delete", type: "novel.delete", clock: baseClock(200), payload: {} }),
    mutation({ mutationId: "restore", type: "novel.restore", clock: baseClock(300), payload: {} }),
    mutation({ mutationId: "edit", type: "novel.patch", generation: 2, clock: baseClock(250), payload: { notes: "Later" } })
  ].map((item, index) => ({ ...item, serverSequence: index + 1 }));
  for (let size = 1; size <= log.length; size++) {
    let state = createSyncState();
    for (let i = 0; i < log.length; i += size) state = applyMutationBatch(state, log.slice(i, i + size));
    assert.equal(materializeNovels(state)[0].notes, "Later");
  }
});

for (const id of ["constructor", "__proto__", "toString"]) {
  test(`a valid ID named ${id} survives apply, serialization and replay`, () => {
    const event = { id, url: "https://example.test/chapter" };
    const create = mutation({ mutationId: id, novelId: id, payload: { title: "Reader", event } });
    const first = applyMutation(createSyncState(), create);
    const replayed = applyMutation(first, create);
    assert.deepEqual(replayed, first);
    assert.equal(materializeNovels(replayed)[0]?.lastReadChapterUrl, event.url);
    assert.deepEqual(Object.keys(replayed.appliedMutations), [id]);
  });
}
