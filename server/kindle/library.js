import { randomUUID } from "node:crypto";
import { createLocalMutation, materializeNovels } from "../../src/lib/sync-core.js";
import { buildLibraryView, workChapters } from "../../src/lib/library-view.js";
import { checkpointEdit, fieldEdit, libraryEditTarget, planExplicitEdit } from "../../src/lib/library-edits.js";
import { STATUS_LABELS } from "../../src/lib/library-fields.js";
import { paginateLibrary, queryLibrary } from "../../src/lib/library-query.js";
import { cachedChapterEntries } from "../chapter-catalog.js";
import { lockedState, pushLockedMutations } from "../sync-push.js";

export const SORTS = { updated: "Recently read", title: "Title A–Z", added: "Recently added", source: "Source", stale: "Oldest read" };
export const STATUSES = { all: "All statuses", ...STATUS_LABELS };
const PAGE_SIZE = 5;

export { publicBookmarkUrl as webUrl } from "../../src/lib/library-fields.js";

export async function loadLibrary(database, subject, query) {
  const { rows: [row] } = await database.query(
    "SELECT state, sequence FROM sync_states WHERE subject = $1", [subject]);
  return { row, model: browse(row?.state || { novels: {} }, query) };
}

export function browse(state, query) {
  const { works } = buildLibraryView(materializeNovels(state));
  const status = Object.hasOwn(STATUSES, query.status) ? query.status : "all";
  const sort = Object.hasOwn(SORTS, query.sort) ? query.sort : "updated";
  const q = String(query.q || "").trim().slice(0, 100);
  const matches = queryLibrary(works, { q, status, sort, chapterSearch: true });
  const { items, page, pages, count } = paginateLibrary(matches, query.page, PAGE_SIZE);
  const book = query.book ? works.find((work) => work.id === query.book) : null;
  return { items, book, total: works.length, count, pages, filters: { q, status, sort, page } };
}

export async function addChapterCounts(database, sites, works) {
  const entries = await cachedChapterEntries(database, sites, works);
  if (!entries) return;
  for (const work of works) work.fresh = workChapters(work, (record) => entries.get(record));
}

export function editDraft(form) {
  const plan = planExplicitEdit(form);
  if (!plan) return null;
  return plan.checkpoint ? checkpointEdit({ id: randomUUID(), ...plan.checkpoint }) : fieldEdit(plan.fields);
}

// Reject a stale form before it can move a bookmark backwards, even if
// another device uploaded a change while the Kindle was asleep.
export async function saveEdit(database, subject, form, draft) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const row = await lockedState(client, subject, { create: false });
    const novel = libraryEditTarget(row?.state, form.id);
    if (novel?.lifecycle !== "active" || String(row.sequence) !== form.sequence || row.state.deviceId !== form.library) {
      await client.query("ROLLBACK");
      return false;
    }
    const mutation = createLocalMutation({ clock: row.state.clock, deviceId: "kindle-web" },
      { novelId: form.id, generation: novel.generation, ...draft });
    const result = await pushLockedMutations(client, subject, [mutation], row);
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
