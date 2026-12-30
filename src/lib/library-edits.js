import {
  changedFields, MAX_BOOKMARK_TEXT, MAX_BOOKMARK_URL, publicBookmarkUrl, STATUS_LABELS
} from "./library-fields.js";
import { canLink } from "./linked-novels.js";
import { normalizeUrl } from "./novel-matching.js";
import { materializeNovel, materializeNovels } from "./sync-core.js";

// Save actions and explicit reads share the same mutation shapes. The
// persistence adapter supplies event IDs and clocks and applies retention.
export function fieldEdit(fields) {
  return { type: "novel.patch", payload: fields };
}

export function checkpointEdit(event) {
  return { type: "checkpoint.record", payload: { event } };
}

export function libraryEditTarget(state, id) {
  const record = state && Object.hasOwn(state.novels, id) && state.novels[id];
  return record && record.lifecycle !== "deleted" ? record : null;
}

// An explicit read is an event even if its URL is unchanged. As with a
// correction, the caller owns persistence, clocks, and event IDs.
export function planExplicitEdit({ action, status, url, label }) {
  if (action === "status" && Object.hasOwn(STATUS_LABELS, status)) {
    return { fields: { status }, checkpoint: null };
  }
  if (action !== "bookmark") return null;
  const link = publicBookmarkUrl(url);
  const chapter = label?.trim();
  if (!link || link.length > MAX_BOOKMARK_URL || !chapter || chapter.length > MAX_BOOKMARK_TEXT) return null;
  return { fields: {}, checkpoint: { url: link, label: chapter, source: "manual" } };
}

/** Plan corrections against the editor's original generation and head.
 * A manual read, by contrast, always records a checkpoint, even on a reread. */
export function planLibraryEdit(state, id, patch, expectedHead, expectedGeneration) {
  const raw = libraryEditTarget(state, id);
  const existing = materializeNovel(raw);
  if (!existing) throw new Error("This book is no longer in the library.");
  if (expectedGeneration !== undefined && expectedGeneration !== raw.generation) {
    throw new Error("This book was restored. Reopen the editor to review your changes.");
  }
  for (const [field, label] of [["novelHomeUrl", "novel home"], ["coverImageUrl", "cover image"]]) {
    if (patch[field] && !normalizeUrl(patch[field])) throw new Error(`Use a valid HTTP or HTTPS ${label} URL.`);
  }
  const fields = changedFields(patch, existing);
  if (Object.hasOwn(patch, "aliasOf")) {
    if (patch.aliasOf && !canLink(id, patch.aliasOf, materializeNovels(state, { includeHistory: false }))) {
      throw new Error("The selected book is missing or would create a circular link.");
    }
    fields.aliasOf = patch.aliasOf || "";
  }
  const editsBookmark = Object.hasOwn(patch, "lastReadChapterUrl") || Object.hasOwn(patch, "lastReadChapterLabel");
  if (editsBookmark && expectedHead !== undefined && expectedHead !== (raw.headCheckpointId || "")) {
    throw new Error("Your bookmark moved while you were editing. Reopen the editor to change the current chapter.");
  }
  const url = normalizeUrl(patch.lastReadChapterUrl);
  if (Object.hasOwn(patch, "lastReadChapterUrl") && !url) throw new Error("Use a valid HTTP or HTTPS chapter URL.");
  const moved = url && url !== normalizeUrl(existing.lastReadChapterUrl);
  if (!moved && Object.hasOwn(patch, "lastReadChapterLabel")) {
    const label = String(patch.lastReadChapterLabel || "").trim();
    if (raw.headCheckpointId) fields.chapterLabelOverride = { eventId: raw.headCheckpointId, label };
    else fields.lastReadChapterLabel = label;
  }
  return {
    generation: raw.generation,
    fields,
    checkpoint: moved ? { url, label: patch.lastReadChapterLabel } : null
  };
}
