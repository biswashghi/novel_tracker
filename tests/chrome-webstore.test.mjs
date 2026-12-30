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

for (const [name, draftVersion, message, expected] of [
  ["new upload", "1.3.0", "", "submitted"],
  ["existing draft", "1.4.0", "", "submitted"],
  ["already submitted", "1.4.0", "The item is currently under review.", "in-review"],
  ["privacy refusal", "1.4.0", "Publish condition not met: provide mandatory privacy information.", /Chrome Web Store publish failed: 400 .*privacy/]
]) {
  test("Chrome Web Store — " + name, async () => {
    const publish = message ? { status: 400, body: JSON.stringify({ error: { message } }) } : undefined;
    const store = fakeStore({ draftVersion, publish });
    const upload = name === "new upload";
    if (expected instanceof RegExp) {
      await assert.rejects(release(store.fetchImpl), expected);
    } else {
      const result = await release(store.fetchImpl);
      assert.equal(result.uploaded, upload);
      assert.equal(result.outcome, expected);
    }
    assert.deepEqual(store.calls, upload ? ["GET item", "PUT upload", "POST publish"] : ["GET item", "POST publish"]);
  });
}
