import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerKindle } from "../server/kindle/index.js";
import { origin, issuer } from "../server/handoff-policy.mjs";
import { databaseTest } from "./fixtures/database.js";

const cookie = response => response.headers["set-cookie"].split(";")[0];
const csrf = response => response.body.match(/name="csrf" value="([^"]+)"/)[1];
const basic = { query: async () => ({ rows: [] }) };

function client(t, database = basic) {
  const app = Fastify();
  const user = { active: true, subject: "ba-kindle", email: "reader@example.org" };
  let state;
  async function identity(sub, message) {
    if (message.action === "start") {
      assert.match(message.challenge, /^[\w-]{43}$/);
      state = sub;
      return { request: "signed" };
    }
    if (message.action === "redeem") {
      assert.equal(sub, state);
      assert.equal(message.code, "receipt");
      return user;
    }
    assert.equal(message.action, "active");
    assert.equal(sub, user.subject);
    if (user.offline) throw Error("Issuer unavailable");
    return { active: user.active };
  }
  app.register(registerKindle, { database, sites: [], identity });
  t.after(() => app.close());
  const get = (path = "", token = "") => app.inject({ url: "/kindle" + path, headers: { cookie: token } });
  const post = (path, token = "", fields = {}, extra = {}) => app.inject({
    method: "POST", url: "/kindle/" + path,
    headers: { cookie: token, "content-type": "application/x-www-form-urlencoded", ...extra },
    payload: new URLSearchParams(fields).toString()
  });
  async function start(remember = false) {
    const pending = cookie(await post("start", "", { remember: remember ? "1" : "0" }));
    const prompt = await get("", pending);
    const code = prompt.body.match(/class="code">([A-Z0-9-]+)/)[1];
    const form = { csrf: csrf(prompt) };
    const connect = await get("/connect");
    const fields = { csrf: csrf(connect), provider: "google", user_code: code.toLowerCase().replace("-", "") };
    const begin = () => post("connect", cookie(connect), fields, { origin });
    const finish = () => post("finish", pending, form);
    const cancel = () => post("logout", pending, form);
    async function open() {
      const first = await begin();
      assert.equal(first.headers.location, issuer + "/authorize?request=signed");
      const phone = cookie(first);
      const callback = "/callback?state=" + state + "&code=receipt";
      return { phone, callback };
    }
    async function confirm() {
      const { phone, callback } = await open();
      assert.equal((await get(callback, phone)).headers.location, "/kindle/approve");
      const screen = await get("/approve", phone);
      assert.ok(screen.body.includes(code));
      assert.ok(screen.body.includes(user.email));
      return (decision = "allow") => post("approve", phone, { csrf: csrf(screen), decision });
    }
    return { pending, connect, fields, begin, open, confirm, finish, cancel };
  }
  return { get, post, start, user };
}

test("pairing needs browser proof, a matching state, explicit consent and a single device claim", async t => {
  const { get, post, start, user } = client(t);
  const { connect, fields, begin, open, finish, pending } = await start();
  assert.equal((await post("connect", cookie(connect), fields, { origin: "https://other.example" })).statusCode, 403);
  assert.equal((await post("connect", "", fields)).statusCode, 403);
  assert.equal((await post("connect", cookie(connect), { ...fields, user_code: "unknown" })).statusCode, 400);
  const { phone, callback } = await open();
  assert.equal((await begin()).statusCode, 400);
  assert.equal((await get(callback, pending)).statusCode, 400);
  assert.equal((await get("/callback?state=wrong", phone)).statusCode, 400);
  assert.equal((await get(callback, phone)).statusCode, 303);
  assert.equal((await get(callback, phone)).statusCode, 400);
  const approval = await get("/approve", phone);
  assert.match(approval.body, /8 hours/);
  assert.equal((await post("approve", phone, { decision: "allow" })).statusCode, 403);
  const consent = () => post("approve", phone, { csrf: csrf(approval), decision: "allow" });
  assert.match((await finish()).body, /Waiting for approval/);
  assert.match((await consent()).body, /Kindle approved/);
  assert.equal((await consent()).statusCode, 400);
  assert.equal((await get("/approve", phone)).statusCode, 400);
  const signed = cookie(await finish());
  assert.notEqual(signed, pending);
  assert.equal((await finish()).statusCode, 401);
  assert.match((await get("", signed)).body, /No synced books/);
  user.offline = true;
  assert.equal((await get("", signed)).statusCode, 503);
  user.offline = false;
  user.active = false;
  assert.equal((await get("", signed)).statusCode, 401);
  user.active = true;
  assert.match((await get("", signed)).body, /Sign in with phone/);
});

test("denial, cancellation on either device and expiration leave no library access", async t => {
  const { start, get } = client(t);
  const denied = await start();
  await (await denied.confirm())("deny");
  assert.match((await denied.finish()).body, /declined/);
  const cancelled = await start();
  const consent = await cancelled.confirm();
  await cancelled.cancel();
  assert.equal((await consent()).statusCode, 400);
  const retry = await start();
  const { phone, callback } = await retry.open();
  assert.match((await get(callback.replace("code=receipt", "error=cancelled"), phone)).body, /cancelled/);
  assert.match((await retry.finish()).body, /declined/);
  const expired = await start();
  const late = await expired.confirm();
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 601000);
  assert.equal((await late()).statusCode, 400);
  assert.equal((await expired.finish()).statusCode, 401);
});

databaseTest("Better Auth Kindle cookies survive restart, exclude old sessions and support remote logout", async (db, t) => {
  const first = client(t, db);
  const second = client(t, db);
  const signIn = async c => {
    const flow = await c.start(true);
    await (await flow.confirm())();
    return cookie(await flow.finish());
  };
  const one = await signIn(first), two = await signIn(second);
  assert.match(one, /^__Host-nt-kindle=ba_/);
  const old = "r_" + "x".repeat(43);
  await db.query("INSERT INTO kindle_sessions VALUES (sha256(convert_to($1,'UTF8')),'ba-kindle',now(),now()+interval '1 day')", [old]);
  assert.match((await first.get("", "__Host-nt-kindle=" + old)).body, /Sign in with phone/);
  const resumed = await second.get("", one);
  assert.match(resumed.body, /No synced books/);
  await second.post("logout", one, { csrf: csrf(resumed), all: "1" });
  for (const key of [one, two]) assert.match((await first.get("", key)).body, /Sign in with phone/);
});
