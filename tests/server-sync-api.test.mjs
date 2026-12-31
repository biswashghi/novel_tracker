import test from "node:test";
import assert from "node:assert/strict";

// Integration suite for server/index.js against the live local stack
// (infra/docker-compose.yml + docker-compose.e2e.yml). Requires:
//   npm run e2e:stack:up
// The e2e realm enables direct access grants so this authenticates headlessly
// as the seeded throwaway user — production realms are untouched.
// Skips automatically when the stack isn't running, so plain `npm test`
// never fails without Docker. CI and `make staging-test` set
// NOVEL_TRACKER_REQUIRE_STACK=1, which turns a missing stack into a hard
// failure so integration coverage can never be mistaken for a green run.

const API_URL = process.env.NOVEL_TRACKER_API_URL || "http://localhost:8792";
const REALM_URL =
  process.env.NOVEL_TRACKER_REALM_URL || "http://localhost:8793/realms/novel-tracker";
const CLIENT_ID = "novel-tracker-extension";
const E2E_USERNAME = "e2e-tester";
const E2E_PASSWORD = "novel-tracker-e2e-password";

const RUN_ID = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const DEVICE_ID = `api-test-device-${RUN_ID}`;

async function fetchJson(url, options = {}, timeoutMs = 30_000) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body, headers: response.headers };
}

async function apiUp() {
  try {
    const probe = await fetch(`${API_URL}/ready`, { signal: AbortSignal.timeout(3_000) });
    return probe.ok;
  } catch {
    return false;
  }
}

let cachedToken = "";
async function getAccessToken() {
  if (cachedToken) return cachedToken;
  const result = await fetchJson(`${REALM_URL}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: CLIENT_ID,
      scope: "openid",
      username: E2E_USERNAME,
      password: E2E_PASSWORD
    }).toString()
  });
  assert.equal(result.ok, true, `direct-grant token request failed: ${JSON.stringify(result.body)}`);
  cachedToken = result.body.access_token;
  assert.ok(cachedToken, "token response missing access_token");
  return cachedToken;
}

async function authedApi(path, options = {}) {
  const token = await getAccessToken();
  return fetchJson(`${API_URL}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      "x-novel-tracker-api-version": "1",
      "x-novel-tracker-client-version": "1.0.2-integration",
      "x-novel-tracker-client-platform": "integration",
      ...(options.headers || {})
    }
  });
}

function pushBatch(mutations) {
  return authedApi("/v1/sync/mutations", { method: "POST", body: JSON.stringify({ mutations }) });
}

function validMutation(overrides = {}) {
  const novelId = overrides.novelId || `api-novel-${RUN_ID}-${Math.random().toString(16).slice(2, 8)}`;
  const now = Date.now();
  return {
    mutationId: `api-mutation-${RUN_ID}-${Math.random().toString(16).slice(2, 8)}`,
    deviceId: DEVICE_ID,
    novelId,
    generation: 1,
    clock: { wallMs: now, logical: 0, actorId: DEVICE_ID },
    type: "novel.create",
    payload: {
      title: `API Test Novel ${RUN_ID}`,
      sourceSite: "example.test",
      event: {
        id: `${novelId}-event`,
        url: `https://example.test/${novelId}/chapter-1`,
        label: "Chapter 1",
        readAt: { wallMs: now, logical: 0, actorId: DEVICE_ID }
      }
    },
    ...overrides
  };
}

const up = await apiUp();
const requireStack = process.env.NOVEL_TRACKER_REQUIRE_STACK === "1";

if (!up) {
  test("server sync API integration prerequisites", { skip: !requireStack }, () => {
    assert.fail("local e2e stack is required but unavailable — run npm run e2e:stack:up");
  });
} else {
  test("chapter lookups require authentication and reject client-supplied URLs", async () => {
    const path = "/v1/chapters/lookup";
    const request = { method: "POST", body: JSON.stringify({ works: [{ site: "royalroad", id: "21220" }] }) };
    assert.equal((await fetchJson(API_URL + path, request)).status, 401);
    const result = await authedApi(path, request);
    assert.equal(result.status, 200);
    assert.ok(Array.isArray(result.body.results));
    assert.equal(result.headers.get("cache-control"), "no-store");
    const bad = { works: [{ site: "royalroad", id: "https://example.test/" }] };
    assert.equal((await authedApi(path, { ...request, body: JSON.stringify(bad) })).status, 400);
  });

  test("readiness proves database migrations and identity configuration", async () => {
    const response = await fetch(`${API_URL}/ready`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.apiVersion, "v1");
    assert.match(body.schema, /^\d{4}_[a-z0-9_-]+\.sql$/);
  });

  async function resetLibrary() {
    const result = await authedApi("/v1/account/data", { method: "DELETE" });
    assert.equal(result.status, 200, "reset the disposable integration account");
  }
  test.before(resetLibrary);
  test.after(resetLibrary);

  test("valid push is acknowledged and returns the canonical state blob", async () => {
    const mutation = validMutation();
    const result = await pushBatch([mutation]);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("x-novel-tracker-api-version"), "1");
    assert.deepEqual(result.body.acknowledgedMutationIds, [mutation.mutationId]);
    assert.equal(result.body.cursor, "1");
    assert.ok(result.body.state, "a batch that applied changes must return the canonical state");
    assert.ok(result.body.state.novels[mutation.novelId], "state contains the created novel");
    assert.equal("appliedMutations" in result.body.state, false, "clients keep their own deduplication map");

    const pull = await authedApi("/v1/sync");
    assert.equal(pull.status, 200);
    assert.ok(Array.isArray(pull.body.mutations));
    assert.ok(pull.body.mutations.some((item) => item.mutationId === mutation.mutationId));
    assert.equal(typeof pull.body.hasMore, "boolean");
  });

  test("an idle pull racing a push never skips the new mutation", async () => {
    const before = await authedApi("/v1/sync");
    const mutation = validMutation();
    const [pull, push] = await Promise.all([
      authedApi("/v1/sync?cursor=" + before.body.cursor),
      pushBatch([mutation])
    ]);
    assert.equal(push.status, 200);
    assert.equal(pull.status, 200);
    const after = await authedApi("/v1/sync?cursor=" + pull.body.cursor);
    const received = [...pull.body.mutations, ...after.body.mutations];
    assert.equal(received.filter(item => item.mutationId === mutation.mutationId).length, 1);
    assert.equal(after.body.cursor, push.body.cursor);
  });

  test("a conflicting API version header is rejected", async () => {
    const result = await authedApi("/v1/sync", {
      headers: { "x-novel-tracker-api-version": "2" }
    });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "API version header does not match request path");
    assert.equal(result.headers.get("x-novel-tracker-api-version"), "1");
  });

  for (const [reason, overrides] of [
    ["invalid-mutation", { type: "bogus.type" }],
    ["payload-too-large", { payload: { title: "Big", notes: "x".repeat(40 * 1024) } }]
  ]) {
    test(`a rejected ${reason} is reported by position and ID and stays out of the log`, async () => {
      const mutation = validMutation(overrides);
      const result = await pushBatch([mutation]);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.acknowledgedMutationIds, []);
      assert.deepEqual(result.body.rejectedMutations, [{ index: 0, mutationId: mutation.mutationId, reason }]);
      const pull = await authedApi("/v1/sync");
      assert.equal(pull.status, 200);
      assert.ok(!pull.body.mutations.some((item) => item.mutationId === mutation.mutationId));
    });
  }

  test("unrepresentable JSON text does not roll back other books in a batch", async () => {
    const bad = validMutation({ payload: { tags: ["broken\ud83d"] } });
    const good = validMutation({ payload: { title: "Reading 📚", notes: "Literal \\u0000" } });
    const result = await pushBatch([bad, good]);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.acknowledgedMutationIds, [good.mutationId]);
    assert.deepEqual(result.body.rejectedMutations, [{ index: 0, mutationId: bad.mutationId, reason: "invalid-mutation" }]);
  });

  test("a novel named after an inherited property is created once and can be updated", async () => {
    const create = validMutation({ novelId: "constructor" });
    create.payload.title = `Distinct work ${RUN_ID}`;
    const first = await pushBatch([create]);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.acknowledgedMutationIds, [create.mutationId]);
    assert.ok(Object.hasOwn(first.body.state.novels, create.novelId));
    const patch = validMutation({ novelId: create.novelId, type: "novel.patch", payload: { notes: "Updated" } });
    const updated = await pushBatch([create, patch]);
    assert.equal(updated.status, 200);
    assert.equal(updated.body.state.novels[create.novelId].fields.notes.value, "Updated");
    assert.equal(Number(updated.body.cursor), Number(first.body.cursor) + 1);
  });

  test("a multi-megabyte body yields per-item rejections instead of a body-size failure", async () => {
    // 10 x ~200KB payloads ≈ 2MB total: under the old 1MB bodyLimit this
    // request died with HTTP 413 before validation ever ran; under the 4MB
    // limit it parses and every oversized item is rejected explicitly.
    const items = Array.from({ length: 10 }, (_, index) =>
      validMutation({
        payload: { title: `Big ${index}`, notes: "x".repeat(200 * 1024) }
      })
    );
    const bodySize = JSON.stringify({ mutations: items }).length;
    assert.ok(bodySize > 1024 * 1024, "batch must exceed the old 1MB bodyLimit");
    assert.ok(bodySize < 4 * 1024 * 1024, "batch must fit the new 4MB bodyLimit");

    const result = await pushBatch(items);
    assert.equal(result.status, 200, `expected 200 with rejections, got ${result.status}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.acknowledgedMutationIds.length, 0);
    assert.equal(result.body.rejectedMutations.length, items.length);
    assert.ok(result.body.rejectedMutations.every((item) => item.reason === "payload-too-large"));
  });

  test("a rejection reports its position so an unusable id can still be dropped", async () => {
    const nameless = validMutation();
    delete nameless.mutationId;
    const good = validMutation();
    const result = await pushBatch([nameless, good]);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.acknowledgedMutationIds, [good.mutationId]);
    assert.equal(result.body.rejectedMutations.length, 1);
    // Position is the only handle the client has on a mutation rejected for
    // having no usable id; without it the mutation stays pending forever.
    assert.equal(result.body.rejectedMutations[0].index, 0);
    assert.equal(result.body.rejectedMutations[0].mutationId, "");
  });

  test("a full legal batch is validated per item rather than refused wholesale", async () => {
    // MAX_MUTATIONS_PER_BATCH x MAX_MUTATION_JSON_BYTES must fit under
    // bodyLimit, or a worst-case legal batch dies on an opaque body-size error
    // before validation ever runs.
    const items = Array.from({ length: 500 }, (_, index) =>
      validMutation({ payload: { title: `Bulk ${index}`, notes: "n".repeat(4000) } })
    );
    const result = await pushBatch(items);
    assert.equal(result.status, 200, `expected 200, got ${result.status}: ${JSON.stringify(result.body)?.slice(0, 200)}`);
    assert.equal(result.body.rejectedMutations.length, 0, "a legal batch has nothing to reject");
    assert.equal(result.body.acknowledgedMutationIds.length, items.length);
  });

  test("duplicate-only replay omits the canonical state blob from the response", async () => {
    const mutation = validMutation();
    const first = await pushBatch([mutation]);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.acknowledgedMutationIds, [mutation.mutationId]);
    assert.ok(first.body.state, "first application must return state");

    const replay = await pushBatch([mutation]);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.acknowledgedMutationIds, [mutation.mutationId], "replay stays idempotent");
    assert.equal(
      replay.body.state,
      undefined,
      "steady-state duplicate batches must not ship the whole canonical blob"
    );
    assert.equal(replay.body.cursor, first.body.cursor, "cursor does not move for duplicates");
  });

  test("fields from newer clients are kept in the canonical state and the pull log", async () => {
    const mutation = validMutation();
    mutation.payload.title = `Forward-compatible ${mutation.novelId}`;
    mutation.payload.readingMode = "scroll";
    mutation.payload.event.ordinal = { chapter: 1 };
    const result = await pushBatch([mutation]);
    assert.deepEqual(result.body.acknowledgedMutationIds, [mutation.mutationId]);
    const canonicalId = result.body.novelIdMappings[0]?.canonicalNovelId || mutation.novelId;
    const novel = result.body.state.novels[canonicalId];
    assert.equal(novel.fields.readingMode.value, "scroll");
    assert.deepEqual(novel.chapterHistory[mutation.payload.event.id].ordinal, { chapter: 1 });

    const pull = await authedApi("/v1/sync");
    const logged = pull.body.mutations.find((item) => item.mutationId === mutation.mutationId);
    assert.equal(logged.payload.readingMode, "scroll");
  });

  test("a mutation that would give a novel too many fields is rejected", async () => {
    const create = validMutation();
    create.payload.title = `Field cap ${create.novelId}`;
    await pushBatch([create]);
    const wide = validMutation({
      novelId: create.novelId,
      type: "novel.patch",
      payload: Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`extra${index}`, index]))
    });
    const result = await pushBatch([wide]);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.acknowledgedMutationIds, []);
    assert.equal(result.body.rejectedMutations[0].reason, "too-many-fields");
  });
  test("a history floor evicts reads below it, and one at the newest read is rejected", async () => {
    const now = Date.now();
    const create = validMutation({ clock: { wallMs: now - 2000, logical: 0, actorId: DEVICE_ID } });
    create.payload.title = `History floor ${create.novelId}`;
    const second = validMutation({
      novelId: create.novelId,
      type: "checkpoint.record",
      clock: { wallMs: now - 1000, logical: 0, actorId: DEVICE_ID },
      payload: { event: { id: `${create.novelId}-event-2`, url: `https://example.test/${create.novelId}/chapter-2`, label: "Chapter 2" } }
    });
    const floor = (at) => validMutation({ novelId: create.novelId, type: "novel.patch", payload: { historyFloor: { at, count: 1 } } });
    const result = await pushBatch([create, second, floor(create.clock), floor(second.clock)]);
    assert.deepEqual(result.body.rejectedMutations.map((item) => [item.index, item.reason]), [[3, "invalid-history-floor"]]);
    const canonicalId = result.body.novelIdMappings[0].canonicalNovelId;
    assert.deepEqual(Object.keys(result.body.state.novels[canonicalId].chapterHistory), [second.payload.event.id]);
  });

  test("Undo protects the restored book from delayed deletes while accepting v1 notes and reads", async () => {
    const create = validMutation();
    create.payload.title = create.novelId;
    const change = (type) => validMutation({ type, novelId: create.novelId, payload: {} });
    const remove = change("novel.delete");
    const restore = change("novel.restore");
    const delayed = change("novel.delete");
    const note = change("novel.patch");
    note.payload = { notes: "Offline note" };
    const read = change("checkpoint.record");
    read.clock.wallMs += 1000;
    read.payload = { event: { id: "after-undo", url: "https://example.test/next", label: "Next" } };
    const orphan = validMutation({ type: "checkpoint.record" });
    orphan.payload = { event: { ...orphan.payload.event, url: "https://orphan.example/unrelated/1" } };
    const result = await pushBatch([create, remove, restore, delayed, note, read, orphan]);
    assert.equal(result.status, 200);
    const canonical = result.body.novelIdMappings[0].canonicalNovelId;
    assert.equal(result.body.state.novels[canonical].generation, 2);
    assert.equal(result.body.state.novels[canonical].lifecycle, "active");
    const book = result.body.state.novels[canonical];
    assert.equal(book.fields.notes.value, "Offline note");
    assert.equal(book.headCheckpointId, "after-undo");
    assert.deepEqual(result.body.rejectedMutations.map(({ reason }) => reason), ["missing-novel"]);
    assert.ok(result.body.acknowledgedMutationIds.includes(delayed.mutationId));
    const log = (await authedApi("/v1/sync?cursor=" + (Number(result.body.cursor) - 2))).body.mutations;
    assert.deepEqual(log.map(({ generation, type }) => [generation, type]), [[2, "novel.patch"], [2, "checkpoint.record"]]);
    assert.equal(result.body.state.novels[orphan.novelId], undefined);
  });

  test("a linked book refers to its canonical root after a merge, including a later batch", async () => {
    const root = validMutation();
    root.payload.title = root.novelId;
    const { body: initial } = await pushBatch([root]);
    const canonical = initial.novelIdMappings[0].canonicalNovelId;
    const duplicate = validMutation({ payload: root.payload });
    const child = validMutation();
    child.payload.title = child.novelId;
    child.payload.aliasOf = duplicate.novelId;
    const { body: merged } = await pushBatch([duplicate, child]);
    assert.equal(merged.novelIdMappings[0].canonicalNovelId, canonical);
    const childId = merged.novelIdMappings[1].canonicalNovelId;
    const { body: later } = await pushBatch([
      validMutation({ novelId: child.novelId, type: "novel.patch", payload: { aliasOf: duplicate.novelId } })
    ]);
    for (const result of [merged, later]) assert.equal(result.state.novels[childId].fields.aliasOf.value, canonical);
  });
}
