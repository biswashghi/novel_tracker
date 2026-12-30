import test from "node:test";
import assert from "node:assert/strict";
import { continueReading } from "../src/lib/continue-reading.js";
import { lastTrackedStatus } from "../src/lib/last-tracked.js";
import { materializeNovels } from "../src/lib/sync-core.js";
import { getLibraryView, getSyncState, updateNovel } from "../src/lib/storage.js";
import { addChapterCounts, browse, editDraft } from "../server/kindle/library.js";
import { details, shelf } from "../server/kindle/views.js";
import { fixtureLibrary, sampleShelf } from "./fixtures/library-parity.js";
import { databaseTest } from "./fixtures/database.js";
import { useLocalLibrary } from "./fixtures/library.js";

useLocalLibrary();

test("widget, Safari tracking and Kindle keep their bookmark limits and URL policies", () => {
  const url = "https://example.test/".padEnd(2048, "a");
  const label = "b".repeat(300);
  const { state, add } = fixtureLibrary();
  add("a", { title: label + "!", event: { id: "start", url, label: label + "!" } });
  const [novel] = materializeNovels(state);
  const [widget] = continueReading([novel]);
  const tracked = lastTrackedStatus(novel, "manual");
  assert.deepEqual([widget.title, widget.chapter, widget.url], [label, label, url]);
  assert.deepEqual([tracked.title, tracked.chapterLabel, tracked.chapterUrl], [label, label, url]);
  const long = { ...novel, lastReadChapterUrl: url + "!" };
  assert.deepEqual(continueReading([long]), []);
  assert.equal(lastTrackedStatus(long, "manual"), null);
  const form = { action: "bookmark", url, label };
  assert.equal(editDraft(form).payload.event.url, url);
  assert.equal(editDraft({ ...form, url: url + "!" }), null);
  assert.equal(editDraft({ ...form, label: label + "!" }), null);
  assert.equal(editDraft({ ...form, url: "https://name@example.test/" }), null);
  const manual = editDraft({ ...form, url: "https://example.test/a#page", label: " chapter " });
  assert.equal(manual.payload.event.url, "https://example.test/a#page");
  assert.equal(manual.payload.event.label, "chapter");
  const html = details(browse(state, { book: "a" }), {}, { state, sequence: 1 }, {});
  assert.match(html, /name="label" required maxlength="300"/);
  assert.match(html, /name="url" required maxlength="2048"/);
});

test("widget snapshot limits eligible works after filtering inactive and linked sources", () => {
  const { state, add } = fixtureLibrary();
  for (const id of ["a", "b", "c", "d", "e"]) add(id);
  for (const status of ["completed", "paused", "dropped"]) add(status, { status });
  add("alias", { aliasOf: "paused" });
  assert.deepEqual(continueReading(materializeNovels(state)).map((item) => item.id), ["e", "d", "c", "b"]);
});

databaseTest("shelf badges read only valid, current catalog rows and never renew demand", async (pool) => {
  const { state, add } = fixtureLibrary();
  const home = "https://www.royalroad.com/fiction/123/book";
  const recent = ["1", "2"].map((key) => ({
    key, label: "Chapter " + key, url: home + "/chapter/" + key, publishedAt: ""
  }));
  add("book", { novelHomeUrl: home, event: { id: "start", ...recent[0] } });
  const snapshot = { keys: ["1", "2"], recent };
  async function badge() {
    const { items } = browse(state, {});
    const rows = async () => (await pool.query("SELECT * FROM chapter_catalog")).rows;
    const before = await rows();
    await addChapterCounts(pool, ["royalroad"], items);
    assert.deepEqual(await rows(), before);
    return items[0].fresh;
  }
  assert.equal(await badge(), null);
  await pool.query(`INSERT INTO chapter_catalog(site, work_id, expires_at, verified_at, outcome, snapshot)
    VALUES ('royalroad', '123', now() + interval '1 day', now(), 'ok', $1)`, [snapshot]);
  assert.equal((await badge()).count, 1);
  await pool.query("UPDATE chapter_catalog SET verified_at = now() - interval '1 year'");
  assert.equal(await badge(), null);
  await pool.query("UPDATE chapter_catalog SET verified_at = now(), outcome = 'gone'");
  assert.equal(await badge(), null);
  await pool.query("UPDATE chapter_catalog SET outcome = 'ok', snapshot = '{}'");
  assert.equal(await badge(), null);
});

test("stored library, widget and Kindle keep the same linked resume targets", async () => {
  const state = sampleShelf();
  const before = structuredClone(state);
  localStorage.setItem("novel-tracker:sync-state", JSON.stringify(state));
  const { novels } = await getLibraryView();
  const widget = continueReading(novels);
  const expected = [
    ["sky", "https://example.test/sky/1"],
    ["ocean", "https://example.test/ocean/1"],
    ["orchard", "https://example.test/mirror/1"]
  ];
  assert.deepEqual(widget.map(({ id, url }) => [id, url]), expected);
  const model = browse(state, { status: "active" });
  assert.deepEqual(model.items.map((item) => item.id), expected.map(([id]) => id));
  const links = [...shelf(model, {}).matchAll(/rel="noreferrer" href="([^"]+)"/g)];
  assert.deepEqual(links.map((match) => match[1]), expected.map(([, url]) => url));
  const html = details(browse(state, { book: "orchard" }), {}, { state }, {});
  assert.match(html, /Reading history[\s\S]*Chapter 3[\s\S]*Chapter 1/);
  assert.deepEqual(state, before);
});

test("Kindle preserves primary status, chapter search and page boundaries", () => {
  const state = sampleShelf();
  const ids = (query) => browse(state, query).items.map((item) => item.id);
  assert.deepEqual(ids({}), ["sky", "ocean", "dusk", "sun", "orchard"]);
  assert.deepEqual(ids({ page: 999 }), ["river"]);
  assert.deepEqual(ids({ q: "  éTÉ " }), ["orchard"]);
  assert.deepEqual(ids({ q: "summer" }), ["orchard"]);
  assert.deepEqual(ids({ q: "chapter 3" }), ["orchard"]);
  assert.deepEqual(ids({ q: "daffodils" }), []);
  assert.deepEqual(ids({ q: "mirror", status: "paused" }), []);
  assert.deepEqual(ids({ q: "mirror", status: "active" }), ["orchard"]);
  assert.equal(browse(state, { q: "missing" }).pages, 1);
});

test("extension corrections and explicit Kindle reads retain distinct intent", async () => {
  localStorage.setItem("novel-tracker:sync-state", JSON.stringify(sampleShelf()));
  await updateNovel("sky", { lastReadChapterLabel: "Clouds" }, "sky-start", 1);
  const state = await getSyncState();
  assert.deepEqual(state.pendingMutations.at(-1).payload, {
    chapterLabelOverride: { eventId: "sky-start", label: "Clouds" }
  });
  assert.equal(Object.keys(state.novels.sky.chapterHistory).length, 1);
  const draft = editDraft({ action: "bookmark", url: "https://example.test/sky/1", label: "Clouds" });
  assert.equal(draft.type, "checkpoint.record");
  assert.equal(draft.payload.event.label, "Clouds");
  await updateNovel("sky", { status: "paused" });
  assert.deepEqual((await getSyncState()).pendingMutations.at(-1).payload,
    editDraft({ action: "status", status: "paused" }).payload);
});
