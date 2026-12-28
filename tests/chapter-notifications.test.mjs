import test from "node:test";
import assert from "node:assert/strict";
import { browserStorage } from "./fixtures/browser-storage.js";
import { NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY } from "../src/lib/new-chapters.js";
import { upsertNovel, deleteNovel } from "../src/lib/storage.js";

for (const action of ["open", "catch up", "delete"]) {
  test(`a notification check uses the current library when readers ${action}`, { timeout: 5000 }, async (t) => {
    const store = new Map([[NEW_CHAPTER_SETTINGS_KEY, { notify: true }]]);
    const storage = browserStorage(store);
    const checked = Promise.withResolvers();
    const set = storage.local.set;
    storage.local.set = async (values) => {
      await set(values);
      if (NEW_CHAPTERS_KEY in values) checked.resolve();
    };
    const alerts = [];
    let message, click, opened;
    globalThis.chrome = {
      runtime: { getURL: (path) => path, onMessage: { addListener(fn) { message = fn; } } },
      storage,
      notifications: {
        create(id, options) { alerts.push({ id, options }); },
        clear() {},
        onClicked: { addListener(fn) { click = fn; } }
      },
      tabs: { create({ url }) { opened = url; } }
    };
    t.after(() => { delete globalThis.chrome; });
    const url = (n) => "https://www.royalroad.com/fiction/123/book/chapter/" + n;
    const save = (n) => upsertNovel({
      sourceSite: "royalroad.com", title: "Book", novelHomeUrl: "https://www.royalroad.com/fiction/123/book",
      lastReadChapterUrl: url(n), lastReadChapterLabel: "Chapter " + n
    });
    await save(33);
    const novel = await save(34);
    store.set(NEW_CHAPTERS_KEY, { novels: {
      [novel.id]: { keys: ["33", "34"], latest: { url: url(34) } }
    } });
    t.mock.method(globalThis, "fetch", async () => {
      if (action === "catch up") await save(35);
      if (action === "delete") await deleteNovel(novel.id);
      return new Response([33, 35, 34].map((n) =>
        `<item><link>${url(n)}</link><title>Chapter ${n}</title></item>`).join(""));
    });
    await import(`../src/background.js?notification=${action}`);
    message({ type: "novel-tracker:check-new-chapters" }, {}, () => {});
    await checked.promise;
    await new Promise((resolve) => setImmediate(resolve));
    if (action !== "open") {
      assert.deepEqual(alerts, []);
      return;
    }
    const [{ id, options }] = alerts;
    assert.match(options.message, /Chapter 35/);
    store.get(NEW_CHAPTERS_KEY).novels[novel.id].latest.url = url(36);
    await click(id);
    assert.equal(opened, url(35));
  });
}

test("a no-op progress report cannot clear the storage-full warning", async (t) => {
  let message;
  let badge;
  const startup = [];
  const { local } = browserStorage();
  globalThis.chrome = {
    runtime: { onMessage: { addListener(fn) { message = fn; } }, onStartup: { addListener(fn) { startup.push(fn); } } },
    storage: { local },
    action: { setBadgeText({ text }) { badge = text; } }
  };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(console, "error", () => {});
  await import("../src/background.js?quota");
  const payload = { title: "Book", lastReadChapterUrl: "https://example.test/chapter/1" };
  await upsertNovel(payload);
  const send = (type) => new Promise((resolve) => message({ type: "novel-tracker:" + type, payload }, {}, resolve));
  t.mock.method(local, "set", async () => { throw new Error("Quota exceeded"); }, { times: 1 });
  assert.match((await send("library-upsert")).error, /Quota/);
  assert.equal(badge, "!");
  assert.equal((await send("auto-progress")).updated, false);
  // An unrelated badge refresh must still show the quota error.
  badge = undefined;
  for (const listener of startup) listener();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(badge, "!");
});
