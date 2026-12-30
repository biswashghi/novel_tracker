import { readingWorks } from "./linked-novels.js";
import { groupNewChapters, newChapters } from "./new-chapters.js";

/** Compute badges only from supplied metadata. No polling or storage here. */
export function workChapters(work, entryFor) {
  return groupNewChapters(work.group, (record) => newChapters(record, entryFor(record)));
}

// Full libraries also need per-source results for editing and stats. A
// paginated caller can omit checked and enrich only the visible groups.
export function buildLibraryView(records, checked) {
  if (!checked) return { novels: records, works: readingWorks(records) };
  const novels = records.map((novel) => ({ ...novel, newChapters: newChapters(novel, checked[novel.id]) }));
  const works = readingWorks(novels).map((work) => ({
    ...work, newChapters: groupNewChapters(work.group, (record) => record.newChapters)
  }));
  return { novels, works };
}

/** Exclude an entire linked group if a popup is already showing a member. */
export function selectRecentWorks(novels, { excludeId, eligible, limit }) {
  return readingWorks(novels)
    .filter((work) => (excludeId === undefined || !work.group.some(({ id }) => id === excludeId)) && eligible(work))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, limit);
}

export function readingHistory(work, { includeLinked = false } = {}) {
  // The storage order also encodes logical clock ties; reverse only on display.
  if (!includeLinked) return work.chapterHistory || [];
  return work.group.flatMap((record) =>
    record.chapterHistory.map((event) => ({ ...event, site: record.sourceSite })))
    .sort((a, b) => b.readAt.localeCompare(a.readAt));
}
