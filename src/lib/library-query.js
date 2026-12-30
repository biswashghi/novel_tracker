import { sortNovels } from "./library-sort.js";
import { DEFAULT_STATUS } from "./library-fields.js";

// The full library matches all predicates on one source. Compact chapter
// search uses the work's status even when the title came from a linked site.
export function queryLibrary(works, { q = "", status = "all", tag = "", sort, chapterSearch = false } = {}) {
  // The compact form already trimmed before applying its length limit.
  // A space at that boundary is part of the search.
  const query = (chapterSearch ? q : q.trim()).toLowerCase();
  const contains = (text) => String(text || "").toLowerCase().includes(query);
  const statusMatches = (value) => status === "all" || value === status;

  function matches(record) {
    if (!chapterSearch && !statusMatches(record.status)) return false;
    const tags = record.tags || [];
    if (tag && !tags.includes(tag)) return false;
    if (!query || contains(record.title) || contains(record.sourceSite)) return true;
    return chapterSearch
      ? contains(tags) || contains(record.lastReadChapterLabel)
      : tags.some(contains) || contains(record.notes);
  }

  return sortNovels(works.filter((work) =>
    (!chapterSearch || statusMatches(work.status || DEFAULT_STATUS)) && work.group.some(matches)), sort);
}

export function paginateLibrary(matches, requested, pageSize) {
  const count = matches.length;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.max(1, Math.min(pages, Math.floor(Number(requested)) || 1));
  return { count, page, pages, items: matches.slice((page - 1) * pageSize, page * pageSize) };
}
