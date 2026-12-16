import test from "node:test";
import assert from "node:assert/strict";
import { releaseToChrome } from "../scripts/chrome-webstore.mjs";

function fakeStore({ draftVersion, publish = { status: 200, body: '{"status":["OK"]}' } }) {
  const calls = [];
  const fetchImpl = async (url, { method = "GET" } = {}) => {
    const { pathname } = new URL(url);
    calls.push(`${method} ${pathname.startsWith("/upload/") ? "upload" : pathname.endsWith("/publish") ? "publish" : "item"}`);
    if (method === "GET") return new Response(JSON.stringify({ crxVersion: draftVersion }), { status: 200 });
    if (method === "PUT") return new Response("{}", { status: 200 });
    return new Response(publish.body, { status: publish.status });
  };
  return { calls, fetchImpl };
}

const release = (fetchImpl) =>
  releaseToChrome({ extensionId: "abc", accessToken: "t", version: "1.4.0", zip: Buffer.from("zip"), fetchImpl });

test("a new version is uploaded and submitted for review", async () => {
  const store = fakeStore({ draftVersion: "1.3.0" });
  const result = await release(store.fetchImpl);
  assert.equal(result.uploaded, true);
  assert.equal(result.outcome, "submitted");
  assert.deepEqual(store.calls, ["GET item", "PUT upload", "POST publish"]);
});

test("a re-run whose upload already went through still submits the draft", async () => {
  const store = fakeStore({ draftVersion: "1.4.0" });
  const result = await release(store.fetchImpl);
  assert.equal(result.uploaded, false);
  assert.equal(result.outcome, "submitted");
  assert.deepEqual(store.calls, ["GET item", "POST publish"]);
});

test("a re-run of a version already in review succeeds; other publish refusals fail the release", async () => {
  const inReview = fakeStore({
    draftVersion: "1.4.0",
    publish: { status: 400, body: '{"error":{"message":"The item is currently under review."}}' }
  });
  assert.equal((await release(inReview.fetchImpl)).outcome, "in-review");

  const refused = fakeStore({
    draftVersion: "1.4.0",
    publish: { status: 400, body: '{"error":{"message":"Publish condition not met: provide mandatory privacy information."}}' }
  });
  await assert.rejects(release(refused.fetchImpl), /Chrome Web Store publish failed: 400 .*privacy/);
});
