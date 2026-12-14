import test from "node:test";
import assert from "node:assert/strict";
import { NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY } from "../src/lib/new-chapters.js";
import { upsertNovel } from "../src/lib/storage.js";

test("a notification opens the announced chapter even after the feed changes", { timeout: 5000 }, async (t) => {
  const store = { [NEW_CHAPTER_SETTINGS_KEY]: { notify: true } };
  const alert = Promise.withResolvers();
  let message, click, opened;
  globalThis.chrome = {
    runtime: { getURL: (path) => path, onMessage: { addListener(fn) { message = fn; } } },
    storage: { local: {
      async get() { return structuredClone(store); },
      async set(values) { Object.assign(store, structuredClone(values)); }
    } },
    notifications: {
      create(id, options) { alert.resolve({ id, options }); },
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
  store[NEW_CHAPTERS_KEY] = { novels: {
    [novel.id]: { keys: ["33", "34"], latest: { url: url(34) } }
  } };
  t.mock.method(globalThis, "fetch", async () => new Response([33, 35, 34].map((n) =>
    `<item><link>${url(n)}</link><title>Chapter ${n}</title></item>`).join("")));
  await import("../src/background.js");
  message({ type: "novel-tracker:check-new-chapters" }, {}, () => {});
  const { id, options } = await alert.promise;
  assert.match(options.message, /Chapter 35/);
  store[NEW_CHAPTERS_KEY].novels[novel.id].latest.url = url(36);
  await click(id);
  assert.equal(opened, url(35));
});
