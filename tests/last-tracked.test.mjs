import test from "node:test";
import assert from "node:assert/strict";
import { lastTrackedStatus, reportLastTracked } from "../src/lib/last-tracked.js";

const novel = {
  title: "  Mother of Learning ",
  lastReadChapterLabel: "2. Life Goes On",
  lastReadChapterUrl: "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301780/2"
};

test("the status carries what the app shows and nothing else", () => {
  const status = lastTrackedStatus(novel, "auto", new Date("2026-09-30T10:00:00Z"));
  assert.deepEqual(status, {
    title: "Mother of Learning",
    chapterLabel: "2. Life Goes On",
    chapterUrl: novel.lastReadChapterUrl,
    source: "auto",
    at: "2026-09-30T10:00:00.000Z"
  });
});

test("anything but an automatic update counts as a manual save", () => {
  assert.equal(lastTrackedStatus(novel, "popup").source, "manual");
  assert.equal(lastTrackedStatus(novel, undefined).source, "manual");
});

test("long text is trimmed to the native handler's limits", () => {
  const status = lastTrackedStatus({ ...novel, title: "x".repeat(500), lastReadChapterLabel: "y".repeat(500) }, "manual");
  assert.equal(status.title.length, 300);
  assert.equal(status.chapterLabel.length, 300);
});

test("a novel without a web chapter URL is not reported", () => {
  assert.equal(lastTrackedStatus({ ...novel, lastReadChapterUrl: "javascript:alert(1)" }, "manual"), null);
  assert.equal(lastTrackedStatus({ ...novel, lastReadChapterUrl: `https://a.test/${"p".repeat(2100)}` }, "manual"), null);
  assert.equal(lastTrackedStatus(null, "manual"), null);
});

test("Safari hands the status to the app", async () => {
  const sent = [];
  const api = { runtime: { sendNativeMessage: async (_app, message) => { sent.push(message); return { stored: true }; } } };
  api.storage = { local: { get: async (key) => ({ [key]: { active: { subject: "reader" } } }) } };
  assert.equal(await reportLastTracked({ ...novel, id: "work" }, "auto", api), true);
  assert.equal(sent[0].subject, "reader");
  assert.equal(sent[0].status.novelId, "work");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "novel-tracker.status.store");
  assert.equal(sent[0].status.title, "Mother of Learning");
});

for (const [name, mode, reply, calls] of [
  ["browser identity", "auto", "browser", 0],
  ["missing native bridge", "auto", "missing", 0],
  ["unreachable app", "manual", "offline", 1],
  ["rejected report", "manual", "invalid", 1]
]) {
  test("last tracked report is optional — " + name, async () => {
    let sent = 0;
    const api = { runtime: {} };
    if (reply === "browser") api.identity = {};
    if (reply !== "missing") api.runtime.sendNativeMessage = async () => {
      sent++;
      if (reply === "offline") throw new Error("app not reachable");
      return { error: "invalid" };
    };
    assert.equal(await reportLastTracked(novel, mode, api), false);
    assert.equal(sent, calls);
  });
}
