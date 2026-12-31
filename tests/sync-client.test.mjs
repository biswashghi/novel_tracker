import test from "node:test";
import assert from "node:assert/strict";
import { applyMutation, applyMutationBatch, createLocalMutation, createSyncState } from "../src/lib/sync-core.js";
import { MAX_PUSH_BATCH } from "../src/lib/sync-client.js";
import { syncClient } from "./fixtures/sync.js";
import {
  API_CLIENT_PLATFORM_HEADER,
  API_CLIENT_VERSION_HEADER,
  API_VERSION_HEADER
} from "../src/lib/api-version.js";

function enqueueLocalMutation(state, draft, options) {
  const mutation = createLocalMutation(state, draft);
  const next = applyMutation(state, mutation, options);
  next.pendingMutations.push(mutation);
  return { state: next, mutation };
}

/**
 * The canonical blob as it actually arrives over the wire. server/index.js
 * deletes `appliedMutations` before persisting and responding (receipts are
 * its durable dedup), so a mock that keeps the field tests a payload the
 * server never sends.
 */
function canonicalStateFromServer(options) {
  const state = createSyncState(options);
  delete state.appliedMutations;
  return state;
}

function withNovel(novelId, title, state = createSyncState({ deviceId: "local-device", now: 1 })) {
  return enqueueLocalMutation(state, {
    novelId,
    generation: 1,
    type: "novel.create",
    payload: { title, sourceSite: "example.test" },
    now: 2 + state.pendingMutations.length
  }).state;
}

test("a local edit with a null character stays recoverable without blocking the next book", async () => {
  const local = withNovel("good", "Ordinary 📚", withNovel("bad", "Imported\u0000title"));
  const [bad, good] = local.pendingMutations;
  const client = syncClient(async (_, { body }) => {
    assert.deepEqual(JSON.parse(body).mutations.map(m => m.novelId), ["good"]);
    return Response.json({ acknowledgedMutationIds: [good.mutationId] });
  });
  const { state } = await client.push(local);
  assert.deepEqual(state.pendingMutations, []);
  assert.deepEqual(state.rejectedChanges, [{ mutation: bad, reason: "invalid-mutation" }]);
});

test("push adopts canonical server state and removes acknowledged local duplicates", async () => {
  const local = withNovel("local-novel", "Novel");
  const client = syncClient(async () => Response.json({
    acknowledgedMutationIds: [local.pendingMutations[0].mutationId],
    novelIdMappings: [{ localNovelId: "local-novel", canonicalNovelId: "cloud-novel" }],
    state: canonicalStateFromServer({ deviceId: "server", now: 3 }),
    cursor: "1"
  }));
  const result = await client.push(local);
  assert.equal(result.state.novels["local-novel"], undefined);
  assert.equal(result.state.deviceId, "local-device");
  assert.equal(result.state.libraryId, "server");
  assert.equal(result.state.pendingMutations.length, 0);
  assert.equal(result.state.cursor, "1");
});

test("requests identify the API contract, extension version, and platform", async () => {
  const calls = [];
  const client = syncClient(async (url, options) => {
    calls.push({ url, options });
    return Response.json({ mutations: [], cursor: "", hasMore: false });
  }, { clientIdentity: { version: "1.2.3.45", platform: "firefox" } });

  await client.pull(createSyncState({ deviceId: "test", now: 1 }));

  assert.equal(calls[0].url, "https://api.test/v1/sync?cursor=");
  assert.equal(calls[0].options.headers[API_VERSION_HEADER], "1");
  assert.equal(calls[0].options.headers[API_CLIENT_VERSION_HEADER], "1.2.3.45");
  assert.equal(calls[0].options.headers[API_CLIENT_PLATFORM_HEADER], "firefox");
});

for (const missingId of [false, true]) {
  const match = missingId ? "position when the ID is unusable" : "mutation ID";
  test(`rejections matched by ${match} are reported once and never retried`, async (t) => {
    const local = withNovel("novel-a", "Good", withNovel("novel-b", "Corrupt"));
    const [rejected, accepted] = local.pendingMutations;
    if (missingId) rejected.mutationId = "";
    const rejection = missingId ? { index: 0, mutationId: "" } : { mutationId: rejected.mutationId };
    const reason = "invalid-mutation";
    const fetch = t.mock.fn(async () => Response.json({
      acknowledgedMutationIds: [accepted.mutationId],
      ...(missingId ? {} : { state: canonicalStateFromServer({ deviceId: "server", now: 4 }) }),
      rejectedMutations: [{ ...rejection, reason }],
      cursor: "2"
    }));
    const client = syncClient(fetch);
    const first = await client.push(local);
    assert.deepEqual(first.rejected, [{ mutationId: rejection.mutationId, reason }]);
    assert.deepEqual(first.state.pendingMutations, []);
    assert.deepEqual(first.state.rejectedChanges, [{ mutation: rejected, reason }]);
    const second = await client.push(first.state);
    assert.deepEqual(second.rejected, []);
    assert.deepEqual(second.state.pendingMutations, []);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test("a canonical blob with no appliedMutations does not break local replay", async () => {
  // Regression: the server strips appliedMutations, adoptCanonicalState spread
  // it straight into local state, and the next applyMutation read undefined —
  // crashing the push and persisting a state that broke every later pull.
  const local = withNovel("novel-keep", "Still pending");
  const client = syncClient(async () => Response.json({
    acknowledgedMutationIds: [],
    state: canonicalStateFromServer({ deviceId: "server", now: 3 }),
    cursor: "4"
  }));
  const result = await client.push(local);
  assert.equal(result.state.pendingMutations.length, 1, "an unacknowledged mutation stays pending");
  assert.deepEqual(Object.keys(result.state.appliedMutations), [local.pendingMutations[0].mutationId]);
  // The persisted state must stay usable for the pull that follows every push.
  assert.doesNotThrow(() => applyMutation(result.state, {
    mutationId: "from-another-device",
    deviceId: "other",
    novelId: "novel-keep",
    generation: 1,
    clock: { wallMs: 9, logical: 0, actorId: "other" },
    type: "novel.patch",
    payload: { title: "Renamed elsewhere" }
  }));
});

test("a slim response with no canonical blob still acks and remaps, but leaves the cursor for a pull", async () => {
  // Duplicate-only batches omit `state`. Acknowledged mutations must still be
  // dropped and the id mappings still have to land or the next push re-creates
  // a novel the server already merged. Its cursor also counts other devices'
  // changes the response doesn't carry, so adopting it would skip them.
  const local = enqueueLocalMutation(withNovel("local-only", "Mapped"), {
    novelId: "local-only",
    generation: 1,
    type: "novel.patch",
    payload: { notes: "second, still pending" },
    now: 3
  }).state;
  const rejected = { ...local.pendingMutations[1], mutationId: "failed-note", payload: { rating: 4 } };
  local.appliedMutations[rejected.mutationId] = true;
  local.rejectedChanges = [{ mutation: rejected, reason: "invalid-mutation" }];
  local.novels["cloud-id"] = withNovel("cloud-id", "Existing").novels["cloud-id"];
  const before = structuredClone(local);
  const firstId = local.pendingMutations[0].mutationId;
  const client = syncClient(async () => Response.json({
    acknowledgedMutationIds: [firstId],
    novelIdMappings: [{ localNovelId: "local-only", canonicalNovelId: "cloud-id" }],
    cursor: "7"
  }));
  const result = await client.push(local);
  assert.deepEqual(local, before);
  assert.deepEqual(Object.keys(result.state.novels), ["cloud-id"]);
  assert.equal(result.state.novels["cloud-id"].fields.rating.value, 4);
  assert.equal(result.state.rejectedChanges[0].mutation.novelId, "cloud-id");
  assert.equal(result.state.novels["cloud-id"].fields.notes.value, "second, still pending");
  assert.equal(result.state.pendingMutations.length, 1, "the acknowledged mutation is dropped");
  assert.notEqual(result.state.pendingMutations[0].mutationId, firstId);
  assert.equal(result.state.pendingMutations[0].novelId, "cloud-id", "survivor is remapped to the canonical id");
  assert.equal(result.cursor, "");
});

test("an oversized pending queue is pushed in server-sized chunks with mappings carried forward", async () => {
  const local = createSyncState({ deviceId: "local-device", now: 1 });
  // This test exercises the transport. Build the pending queue without replaying every prefix.
  local.pendingMutations = Array.from({ length: MAX_PUSH_BATCH * 2 + 200 }, (_, index) =>
    createLocalMutation(local, {
      mutationId: `read-${index}`,
      now: 2 + index,
      novelId: "local-novel",
      generation: 1,
      type: "checkpoint.record",
      payload: { event: { id: `event-${index}`, url: `https://example.test/${index}` } }
    })
  );
  const ids = (mutations) => mutations.map(({ mutationId }) => mutationId);
  const expected = ids(local.pendingMutations);
  const batches = [];
  const client = syncClient(async (_url, options) => {
    const { mutations } = JSON.parse(options.body);
    batches.push(mutations);
    return Response.json({
      acknowledgedMutationIds: ids(mutations),
      novelIdMappings: batches.length === 1 ? [{ localNovelId: "local-novel", canonicalNovelId: "cloud-novel" }] : [],
      cursor: String(batches.length)
    });
  });
  const populated = applyMutationBatch(local, local.pendingMutations);
  const { state } = await client.push(populated);
  assert.deepEqual(batches.map((batch) => batch.length), [MAX_PUSH_BATCH, MAX_PUSH_BATCH, 200]);
  assert.deepEqual(ids(batches.flat()), expected);
  assert.ok(batches[0].every((item) => item.novelId === "local-novel"));
  assert.ok(batches.slice(1).flat().every((item) => item.novelId === "cloud-novel"), "later chunks use the canonical id from the first response");
  assert.equal(state.pendingMutations.length, 0);
});

test("a refused token is refreshed once and the request succeeds", async () => {
  const tokens = [];
  const client = syncClient(async (_url, { headers }) => {
    tokens.push(headers.authorization);
    return headers.authorization === "Bearer fresh"
      ? Response.json({ ok: true })
      : new Response(null, { status: 401 });
  }, { getAccessToken: async (options) => (options?.forceRefresh ? "fresh" : "stale") });
  assert.deepEqual(await client.request("/v1/sync"), { ok: true });
  assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
});

test("a pull that claims more pages without moving its cursor stops instead of looping", async () => {
  const client = syncClient(async () => Response.json({ mutations: [], cursor: "5", hasMore: true }));
  await assert.rejects(client.pull({ ...createSyncState({ deviceId: "device" }), cursor: "5" }), /no progress/);
});

test("a full mixed reply preserves rejected data and other accounts' checkpoints", async () => {
  const accepted = withNovel("accepted", "Accepted");
  const local = withNovel("keep", "Recoverable", accepted);
  local.syncAccounts = { prior: { cursor: "42" } };
  const [good, bad] = local.pendingMutations;
  const client = syncClient(async () => Response.json({
    acknowledgedMutationIds: [good.mutationId],
    rejectedMutations: [{ mutationId: bad.mutationId, reason: "invalid-mutation" }],
    state: { ...canonicalStateFromServer({ deviceId: "server" }), novels: accepted.novels }
  }));
  const { state } = await client.push(local);
  assert.equal(state.novels.keep.fields.title.value, "Recoverable");
  assert.deepEqual(state.rejectedChanges, [{ mutation: bad, reason: "invalid-mutation" }]);
  assert.deepEqual(state.syncAccounts, local.syncAccounts);
});

for (const replaced of [true, false]) {
  test(`a paginated snapshot ${replaced ? "preserves local data on account reset" : "removes purged books and replays unsent creates"}`, async () => {
    const local = withNovel("offline", "Offline", withNovel("old", "Old"));
    local.pendingMutations.shift();
    local.libraryId = "original";
    local.cursor = "12";
    const seen = [];
    const client = syncClient(async (url) => {
      const cursor = new URL(url).searchParams.get("cursor");
      seen.push(cursor);
      return Response.json({
        snapshot: true, libraryId: replaced ? "new" : "original", cursor: cursor === "page" ? "17" : "page",
        hasMore: cursor !== "page", mutations: cursor === "page" ? withNovel("cloud", "Cloud").pendingMutations : []
      });
    });
    const { state, reset } = await client.pull(local);
    assert.deepEqual(seen, replaced ? ["12", "", "page"] : ["12", "page"]);
    assert.equal(reset, replaced);
    assert.equal(Boolean(state.novels.old), replaced);
    assert.equal(state.novels.offline.fields.title.value, "Offline");
    assert.equal(state.novels.cloud.fields.title.value, "Cloud");
  });
}

test("an interrupted snapshot never commits a partial replacement", async () => {
  const local = withNovel("old", "Keep");
  local.pendingMutations = [];
  const pages = [
    { snapshot: true, cursor: "snapshot:page", mutations: [], hasMore: true },
    { cursor: "0", mutations: [], hasMore: false }
  ];
  await assert.rejects(syncClient(async () => Response.json(pages.shift())).pull(local), /changed during sync/);
  assert.ok(local.novels.old);
});

test("a rejected stale create cannot resurrect a purged book or block a later generation", async () => {
  const local = withNovel("old", "Old");
  const stale = local.pendingMutations.pop();
  local.rejectedChanges = [{ mutation: stale, reason: "stale-generation" }];
  const client = syncClient(async (_url, { body }) => {
    if (!body) return Response.json({ snapshot: true, cursor: "9", mutations: [] });
    const { mutations } = JSON.parse(body);
    assert.deepEqual(mutations.map((item) => item.generation), [2]);
    return Response.json({ acknowledgedMutationIds: ["later"] });
  });
  const { state } = await client.pull(local);
  assert.deepEqual(state.novels, {});
  state.pendingMutations.push({ ...stale, generation: 2, mutationId: "later" });
  const pushed = await client.push(state);
  assert.deepEqual(pushed.rejected, []);
  assert.deepEqual(pushed.state.rejectedChanges, local.rejectedChanges);
});
