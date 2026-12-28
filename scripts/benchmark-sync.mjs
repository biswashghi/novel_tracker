// Run via make sync-benchmark against a disposable Compose project only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { API_ROUTES, apiClientHeaders } from "../src/lib/api-version.js";

const project = process.argv[2];
assert.match(project, /^nt-perf-\d+$/);
function docker(...args) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}
function endpoint(service, internalPort) {
  const address = docker("port", project + "-" + service + "-1", String(internalPort));
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return "http://" + address;
}
const api = endpoint("api", 3000);
const auth = endpoint("keycloak", 8080);
const sql = query => docker("exec", project + "-postgres-1", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "novel_tracker", "-c", query);
assert.equal(sql("SELECT count(*) FROM sync_states"), "0", "Use a fresh benchmark stack");
sql("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
const token = await fetch(auth + "/realms/novel-tracker/protocol/openid-connect/token", {
  method: "POST", redirect: "error",
  body: new URLSearchParams({
    grant_type: "password", client_id: "novel-tracker-extension", scope: "openid",
    username: "e2e-tester", password: "novel-tracker-e2e-password"
  })
}).then(r => r.json());
assert.ok(token.access_token);
let requests = 0, bytes = 0, serial = 0, uploads = 0;
const uploadGroups = [];
async function request(path, mutations) {
  const response = await fetch(api + path, {
    method: mutations ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: {
      ...apiClientHeaders({ version: "1.0.2-integration", platform: "integration" }),
      authorization: "Bearer " + token.access_token, "content-type": "application/json"
    },
    body: mutations && JSON.stringify({ mutations })
  });
  assert.equal(response.status, 200, path);
  const raw = await response.text();
  requests++;
  if (mutations) uploads++;
  bytes += Buffer.byteLength(raw);
  return JSON.parse(raw);
}
async function push(batch) {
  const result = await request(API_ROUTES.pushMutations, batch);
  assert.deepEqual(result.acknowledgedMutationIds, batch.map(m => m.mutationId));
  return result;
}
function mutation(id, type, payload, deviceId = "a") {
  return {
    novelId: "book-" + id, mutationId: "m-" + ++serial, generation: 1, deviceId, type, payload,
    clock: { wallMs: Date.now(), logical: serial, actorId: deviceId }
  };
}
function position(id, device) {
  return mutation(id, "novel.patch", {
    readingPosition: { url: "https://example.test/" + id, progress: (serial % 100) / 100 }
  }, device);
}
function counters() {
  const [calls, wal, updates, lockMs] = sql(`SELECT sum(calls), sum(wal_bytes),
    coalesce(sum(calls) FILTER (WHERE query LIKE 'UPDATE sync_states%'), 0),
    coalesce(sum(total_exec_time) FILTER (WHERE query LIKE 'SELECT pg_advisory_xact_lock%'), 0)
    FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`).split("|").map(Number);
  const stats = docker("exec", project + "-api-1", "cat", "/sys/fs/cgroup/cpu.stat", "/sys/fs/cgroup/memory.peak");
  return { calls, wal, updates, lockMs, cpu: Number(stats.match(/usage_usec (\d+)/)[1]), peak: Number(stats.split("\n").at(-1)) };
}
let size = 0, cursor = "0";
async function measure(name, work) {
  const start = counters(), first = requests, initial = bytes, firstUpload = uploads, times = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    await work();
    times.push(performance.now() - t);
  }
  const end = counters();
  if (uploads > firstUpload) uploadGroups.push({ size, name, firstUpload, endUpload: uploads });
  times.sort((a,b) => a-b);
  const updates = end.updates - start.updates;
  console.log([size, name, requests-first, times[1].toFixed(1), times[2].toFixed(1),
    bytes-initial, end.calls-start.calls, updates, end.wal-start.wal, (end.lockMs-start.lockMs).toFixed(2),
    Math.round((end.cpu-start.cpu)/1000), Math.round(end.peak/1048576)].join("\t"));
  if (name === "retry" || name === "invalid") assert.equal(updates, Number(process.env.EXPECT_NOOP_UPDATES || 0));
}
console.log("books\tcase\treqs\tp50ms\tp95ms\tbytes\tSQL\twrites\tWAL\tlockMs\tCPUms\tpeakMiB");
for (const target of [20, 200, 1000]) {
  const seed = [];
  for (let i = size; i < target; i++) {
    seed.push(mutation(i, "novel.create", { title: "Book " + i, novelHomeUrl: "https://example.test/" + i }));
  }
  if (target === 200) {
    for (let i = 0; i < 1000; i++) {
      seed.push(mutation(i % target, "checkpoint.record", {
        event: { id: "chapter-" + i, url: "https://example.test/read/" + i, label: "Chapter " + i }
      }));
    }
  }
  size = target;
  while (seed.length) {
    const result = await push(seed.splice(0, 500));
    cursor = result.cursor;
    if (!seed.length) assert.equal(Object.keys(result.state.novels).length, size);
  }
  await measure("idle", async () => {
    const page = await request(API_ROUTES.pullSync + "?cursor=" + cursor);
    assert.deepEqual(page.mutations, []);
    assert.equal(page.cursor, cursor);
  });
  let last;
  for (const count of [1, 100, 500]) {
    await measure("push" + count, async () => {
      last = Array.from({ length: count }, (_, i) => position(i % size));
      const result = await push(last);
      assert.equal(Number(result.cursor), Number(cursor) + count);
      cursor = result.cursor;
    });
  }
  await measure("retry", async () => {
    const result = await push(last);
    assert.equal(result.cursor, cursor);
    assert.equal(result.state, undefined);
  });
  await measure("invalid", async () => {
    const result = await request(API_ROUTES.pushMutations, [{}]);
    assert.equal(result.rejectedMutations[0].index, 0);
    assert.equal(result.cursor, cursor);
  });
  await measure("pair", async () => {
    const results = await Promise.all([push([position(0, "a")]), push([position(1, "b")])]);
    assert.deepEqual(results.map(r => Number(r.cursor)).sort((a,b) => a-b), [Number(cursor)+1, Number(cursor)+2]);
    cursor = String(Number(cursor)+2);
  });
  sql("UPDATE sync_states SET log_floor_sequence = sequence");
  await measure("stale", async () => {
    let page, next = "0";
    const ids = new Set();
    do {
      page = await request(API_ROUTES.pullSync + "?cursor=" + encodeURIComponent(next));
      page.mutations.forEach(m => ids.add(m.novelId));
      assert.notEqual(page.cursor, next);
      next = page.cursor;
    } while (page.hasMore);
    assert.equal(next, cursor);
    assert.equal(ids.size, size);
  });
}

// Simulate an expired deletion and legacy dedup data before the janitor runs.
// An otherwise empty push must still persist cleanup and block offline replay.
if (!process.env.EXPECT_NOOP_UPDATES) {
  const deleted = await push([mutation(0, "novel.delete", {})]);
  sql(`UPDATE sync_states SET state = jsonb_set(state, '{novels,book-0,deletedAtMs}', '1')
       || '{"appliedMutations":{}}'::jsonb`);
  assert.equal((await push([])).cursor, deleted.cursor);
  assert.equal(sql("SELECT state ? 'appliedMutations' OR (state->'novels') ? 'book-0' FROM sync_states"), "f");
  assert.equal(sql("SELECT count(*) FROM sync_mutations WHERE mutation->>'novelId' = 'book-0'"), "0");
  assert.equal((await push([position(0, "b")])).cursor, deleted.cursor);
}

// Read once, outside the measured work. This isolated project has one
// writer. Concurrent uploads within a pair belong to the same group.
const events = docker("logs", project + "-api-1").split("\n")
  .filter(line => line.includes('"api-client-request"'))
  .map(line => JSON.parse(line))
  .filter(row => row.route === API_ROUTES.pushMutations && row.method === "POST");
if (events.some(row => row.upload) || !process.env.BENCHMARK_IMAGE) {
  assert.equal(events.length, uploads, "Expected a profile for every upload, including seeds");
  const columns = ["requestBytes", "responseBytes", "poolMs", "advisoryLockMs", "stateReadMs", "stateDecodeMs",
    "prepareMs", "lookupMs", "mergeMs", "logWriteMs", "stateEncodeMs", "stateWriteMs", "commitMs", "responseEncodeMs"];
  console.log(["books", "upload medians", ...columns].join("\t"));
  for (const { size, name, firstUpload, endUpload } of uploadGroups) {
    const rows = events.slice(firstUpload, endUpload).map(row => {
      assert.ok(Number.isFinite(row.upload.advisoryLockMs) && Number.isFinite(row.upload.responseEncodeMs));
      return { ...row, ...row.upload };
    });
    const medians = columns.map(key => {
      const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
      return values[Math.floor((values.length - 1) / 2)] ?? "-";
    });
    console.log([size, name, ...medians].join("\t"));
  }
}
