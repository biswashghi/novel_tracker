import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const bridge = await readFile(new URL("../safari-native/app-bridge.js", import.meta.url), "utf8");

/** Runs the app's page with one chapter waiting from the share menu. */
async function openApp(syncReply, laterReply = syncReply) {
  const calls = [];
  const waiting = [{ id: "share-1", chapter: JSON.stringify({ title: "Mother of Learning" }) }];
  const page = {
    novelTrackerApp: { clientPlatform: "ios", version: "1.0.0", os: "ios" },
    location: { origin: "null", href: "novel-tracker-app://library/options.html" },
    webkit: {
      messageHandlers: {
        novelTracker: {
          async postMessage({ op, id }) {
            if (op === "shared.list") return [...waiting];
            if (op === "shared.remove") waiting.splice(waiting.findIndex((save) => save.id === id), 1);
            return {};
          }
        }
      }
    },
    fetch() {}, addEventListener() {}, structuredClone, URL, setTimeout, clearTimeout, console: { warn() {} }
  };
  vm.runInNewContext(bridge, page);
  page.browser.runtime.onMessage.addListener((message, _sender, reply) => {
    calls.push(message.type.replace("novel-tracker:", ""));
    reply(message.type === "novel-tracker:sync-now" ? syncReply : {});
    return true;
  });
  await page.novelTrackerSync();
  syncReply = laterReply;
  return { calls, waiting, page };
}

test("a shared chapter is added only after a sync, so it can't replace newer details", async () => {
  const { calls, waiting } = await openApp({ sync: { state: "synced" } });
  assert.deepEqual(calls, ["sync-now", "library-save-shared", "sync-now"]);
  assert.equal(waiting.length, 0);
});

test("a shared chapter keeps waiting when the sync fails", async () => {
  const { calls, waiting } = await openApp({ error: "offline" });
  assert.deepEqual(calls, ["sync-now"]);
  assert.equal(waiting.length, 1);
});

test("the Sync button also adds a chapter that waited while offline", async () => {
  const { waiting, page } = await openApp({ error: "offline" }, { sync: { state: "synced" } });
  assert.equal(waiting.length, 1);
  const reply = await page.browser.runtime.sendMessage({ type: "novel-tracker:sync-now" });
  assert.equal(reply.sync.state, "synced");
  assert.equal(waiting.length, 0);
});

test("aborting a chapter lookup cancels the matching native task", async () => {
  const { page } = await openApp({ error: "offline" });
  Object.assign(page, { crypto, Headers, Response, navigator: { userAgent: "Test" } });
  const messages = [];
  const waiting = Promise.withResolvers();
  page.webkit.messageHandlers.novelTracker.postMessage = async (message) => {
    messages.push(message);
    if (message.op === "fetch") return waiting.promise;
  };
  const controller = new AbortController();
  const pending = page.fetch("https://example.org/chapter", { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(messages.map(({ op }) => op), ["fetch", "cancelFetch"]);
  assert.ok(messages[0].id);
  assert.equal(messages[1].id, messages[0].id);
  waiting.resolve({ status: 200, body: "" });
});
