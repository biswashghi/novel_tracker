import { randomUUID } from "node:crypto";
import { createLocalMutation, materializeNovels } from "../../src/lib/sync-core.js";
import { readingWorks } from "../../src/lib/linked-novels.js";
import { STATUS_LABELS } from "../../src/lib/library-editor.js";
import { sortNovels } from "../../src/lib/library-sort.js";
import { newChapters, groupNewChapters } from "../../src/lib/new-chapters.js";
import { MAX_AGE_MS, validSnapshot } from "../../src/lib/chapter-catalog.js";
import { siteForUrl } from "../../src/sites/index.js";
import { pushMutations } from "../sync-push.js";

export const SORTS = { updated: "Recently read", title: "Title A–Z", added: "Recently added", source: "Source", stale: "Oldest read" };
export const STATUSES = { all: "All statuses", ...STATUS_LABELS };
const PAGE_SIZE = 5;

export function webUrl(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Old bookmarks can contain invalid URLs. */ }
  return "";
}

export function browse(state, query) {
  const works = readingWorks(materializeNovels(state));
  const status = Object.hasOwn(STATUSES, query.status) ? query.status : "all";
  const sort = Object.hasOwn(SORTS, query.sort) ? query.sort : "updated";
  const q = String(query.q || "").trim().slice(0, 100);
  const matches = works.filter((work) =>
    (status === "all" || (work.status || "active") === status) &&
    (!q || work.group.some((record) => [record.title, record.sourceSite, record.tags, record.lastReadChapterLabel]
      .some((field) => String(field || "").toLowerCase().includes(q.toLowerCase())))));
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const page = Math.max(1, Math.min(pages, Math.floor(Number(query.page)) || 1));
  const items = sortNovels(matches, sort).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const book = query.book ? works.find((work) => work.id === query.book) : null;
  return { items, book, total: works.length, count: matches.length, pages, filters: { q, status, sort, page } };
}

// Only consult already cached, public metadata. Viewing a shelf must not
// enroll the reader's books in background checks or renew catalog demand.
export async function addChapterCounts(database, sites, works) {
  const sources = new Map();
  for (const work of works) {
    for (const novel of work.group) {
      const site = siteForUrl(novel.novelHomeUrl || novel.lastReadChapterUrl);
      if (!site?.newChapters || !sites.includes(site.id)) continue;
      const id = site.newChapters.workId(novel);
      if (id) sources.set(novel, { site: site.id, id, source: site.newChapters });
    }
  }
  if (!sources.size) return;
  const entries = [...sources.values()];
  const { rows } = await database.query(
    `SELECT site, work_id, snapshot FROM chapter_catalog
     WHERE (site, work_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))
       AND verified_at > now() - $3 * interval '1 millisecond' AND outcome <> 'gone'`,
    [entries.map((entry) => entry.site), entries.map((entry) => entry.id), MAX_AGE_MS]);
  const hits = new Map(rows.map((row) => [row.site + ":" + row.work_id, row.snapshot]));
  for (const work of works) {
    work.fresh = groupNewChapters(work.group, (record) => {
      const entry = sources.get(record);
      if (!entry) return null;
      const snapshot = hits.get(entry.site + ":" + entry.id);
      if (!validSnapshot(snapshot, entry.source, entry.id)) return null;
      return newChapters(record, { ...snapshot, latest: snapshot.recent.at(-1) });
    });
  }
}

export function editDraft(form) {
  if (form.action === "status" && Object.hasOwn(STATUS_LABELS, form.status)) {
    return { type: "novel.patch", payload: { status: form.status } };
  }
  const url = webUrl(form.url);
  const label = form.label?.trim();
  if (form.action === "bookmark" && url && url.length <= 2048 && label && label.length <= 300) {
    return { type: "checkpoint.record", payload: { event: { id: randomUUID(), url, label, source: "manual" } } };
  }
  return null;
}

// Reject a stale form before it can move a bookmark backwards, even if
// another device uploaded a change while the Kindle was asleep.
export async function saveEdit(database, subject, form, draft) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [subject]);
    const { rows: [row] } = await client.query(
      "SELECT sequence, state FROM sync_states WHERE subject = $1 FOR UPDATE", [subject]);
    const novel = row && Object.hasOwn(row.state.novels, form.id) && row.state.novels[form.id];
    if (novel?.lifecycle !== "active" || String(row.sequence) !== form.sequence || row.state.deviceId !== form.library) {
      await client.query("ROLLBACK");
      return false;
    }
    const mutation = createLocalMutation({ clock: row.state.clock, deviceId: "kindle-web" },
      { novelId: form.id, generation: novel.generation, ...draft });
    const result = await pushMutations(client, subject, [mutation]);
    if (result.rejectedMutations.length || result.novelIdMappings[0]?.canonicalNovelId !== form.id) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
