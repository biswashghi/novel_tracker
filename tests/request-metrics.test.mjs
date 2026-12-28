import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { ApiLogController, requestMetrics } from "../server/request-metrics.js";
import { databaseProbe } from "../server/readiness.js";
import { registerUpload } from "../server/sync-upload.js";
import { API_ROUTES } from "../src/lib/api-version.js";
import { createLocalMutation, createSyncState } from "../src/lib/sync-core.js";
import { databaseTest } from "./fixtures/database.js";

function fixture(t) {
  const logs = [];
  const app = Fastify({
    logger: { stream: { write: line => logs.push(JSON.parse(line)) } },
    logController: new ApiLogController()
  });
  t.after(() => app.close());
  return { app, logs };
}

test("healthy probes stay quiet, failures and normal request logs remain visible", async t => {
  const { app, logs } = fixture(t);
  for (const path of ["/ready", "/health", "/ready-more"]) {
    app.get(path, async (request, reply) => reply.code(request.query.fail ? 503 : 200).send({}));
  }
  for (const path of ["/ready", "/health"]) {
    for (const method of ["GET", "HEAD"]) {
      assert.equal((await app.inject({ method, url: path })).statusCode, 200);
    }
  }
  assert.equal(logs.length, 0);
  assert.equal((await app.inject("/ready?fail=1")).statusCode, 503);
  assert.deepEqual(logs.map(row => [row.event, row.route, row.statusCode]), [["probe-failed", "/ready", 503]]);
  await app.inject("/ready-more");
  assert.ok(logs.some(row => row.msg === "request completed"));
});

test("readiness covers pool wait, bounds outstanding queries and recovers after a timeout", async () => {
  let calls = 0;
  const blocked = Promise.withResolvers();
  const probe = databaseProbe({
    async query() {
      if (++calls === 1) return blocked.promise;
      if (calls === 2) throw new Error("disconnected");
    }
  }, 10);
  await Promise.all([assert.rejects(probe(), /timed out/), assert.rejects(probe(), /timed out/)]);
  await assert.rejects(probe(), /timed out/);
  assert.equal(calls, 1);
  blocked.resolve();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(probe(), /disconnected/);
  await probe();
  assert.equal(calls, 3);
});

test("request metrics use the registered route and leave unknown body lengths unset", () => {
  const request = { method: "GET", headers: {}, url: "/v1/secret?cursor=private", routeOptions: {} };
  assert.deepEqual(requestMetrics(request, { elapsedTime: 1.23456, statusCode: 404, getHeader() {} }), {
    route: "unmatched", method: "GET", statusCode: 404, elapsedMs: 1.235,
    requestBytes: null, responseBytes: null, upload: undefined
  });
});

function uploadFixture(t, pool) {
  const { app } = fixture(t);
  const metrics = [];
  app.addHook("preHandler", async request => { request.userSubject = "private-account"; });
  app.addHook("onResponse", async (request, reply) => { metrics.push(requestMetrics(request, reply)); });
  registerUpload(app, pool);
  const send = mutations => app.inject({
    url: API_ROUTES.pushMutations + "?cursor=private", method: "POST",
    headers: { authorization: "Bearer private-token" }, payload: { mutations }
  });
  return { send, metrics };
}

test("validation and failed writes retain partial timings and never report a successful commit", async t => {
  const events = [];
  const client = {
    async query(sql, args) {
      if (sql.startsWith("UPDATE sync_states")) {
        events.push(JSON.parse(args[1]));
        throw new Error("write failed");
      }
      if (sql === "ROLLBACK" || sql === "COMMIT") events.push(sql);
      return { rowCount: 0, rows: [] };
    },
    release() { events.push("release"); }
  };
  const { send, metrics } = uploadFixture(t, {
    async connect() { events.push("connect"); return client; }
  });
  const invalid = await send("not an array");
  assert.equal(invalid.statusCode, 400);
  assert.equal(metrics.at(-1).upload.stateReadMs, undefined);
  assert.equal(metrics.at(-1).upload.responseEncodeMs, undefined);
  assert.equal((await send(Array(501).fill(null))).statusCode, 413);
  assert.deepEqual(events, []);
  const mutation = createLocalMutation(createSyncState(), {
    novelId: "test", generation: 1, type: "novel.create", payload: { title: "book" }
  });
  assert.equal((await send([mutation])).statusCode, 500);
  assert.equal(events[1].novels.test.fields.title.value, "book");
  assert.deepEqual(events.slice(2), ["ROLLBACK", "release"]);
  const { upload } = metrics.at(-1);
  assert.ok(upload.stateEncodeMs >= 0);
  assert.equal(upload.stateWriteMs, undefined);
  assert.equal(upload.commitMs, undefined);
  assert.equal(upload.responseEncodeMs, undefined);
});

databaseTest("upload profiles isolate concurrent requests, redact content and skip writes on retry", async (pool, t) => {
  const { send, metrics } = uploadFixture(t, pool);
  const mutation = createLocalMutation(createSyncState(), {
    novelId: "private-book", generation: 1, type: "novel.create", payload: { title: "秘密", notes: "private-note" }
  });
  const first = await send([mutation]);
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().state.novels["private-book"].fields.title.value, "秘密");
  assert.equal(first.json().upload, undefined);
  assert.equal(metrics[0].requestBytes, Buffer.byteLength(JSON.stringify({ mutations: [mutation] })));
  assert.equal(metrics[0].responseBytes, Buffer.byteLength(first.body));
  assert.ok(metrics[0].upload.stateInitMs >= 0);
  assert.ok(metrics[0].upload.stateWriteMs >= 0);
  assert.ok(metrics[0].upload.stateEncodeMs >= 0);
  await Promise.all([send([mutation]), send([])]);
  assert.deepEqual(metrics.slice(1).map(m => m.upload.batchSize).sort(), [0, 1]);
  for (const { upload } of metrics.slice(1)) {
    for (const key of ["receiveAndParseMs", "advisoryLockMs", "stateReadMs", "stateDecodeMs",
      "lookupMs", "mergeMs", "logWriteMs", "commitMs", "responseEncodeMs"]) assert.ok(upload[key] >= 0, key);
    assert.equal(upload.stateWriteMs, undefined);
    assert.equal(upload.stateInitMs, undefined);
  }
  assert.doesNotMatch(JSON.stringify(metrics), /private|秘密|token|deviceId|novelId|mutationId/);
});
