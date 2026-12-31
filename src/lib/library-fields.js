import { getHostname, normalizeUrl, parseWebUrl } from "./novel-matching.js";

export const DEFAULT_STATUS = "active";
export const STATUS_LABELS = Object.freeze({ active: "Reading", paused: "Paused", completed: "Completed", dropped: "Dropped" });

export function isFollowedStatus(status) {
  return status !== "completed" && status !== "dropped";
}

export const MAX_BOOKMARK_TEXT = 300;
export const MAX_BOOKMARK_URL = 2048;

// Native snapshots carry the original URL and preserve its exact spelling.
export function isSnapshotUrl(url) {
  return /^https?:\/\//.test(url) && url.length <= MAX_BOOKMARK_URL;
}

// Server-rendered links and explicit reads retain anchors but never credentials.
export function publicBookmarkUrl(value) {
  const url = parseWebUrl(value);
  return url && !url.username && !url.password ? url.href : "";
}

export const MAX_TAG_LENGTH = 40;
export const MAX_TAGS = 20;
export const MAX_NOTES_LENGTH = 4000;

// Keep existing UTF-16 length limits without leaving half of an emoji in
// a stored field, a native widget snapshot or a Kindle checkpoint.
export function limitText(text, limit = MAX_BOOKMARK_TEXT) {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

export function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  const seen = new Set();
  const tags = [];

  for (const raw of list) {
    const tag = limitText(String(raw || "").trim().replace(/\s+/g, " "), MAX_TAG_LENGTH);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }

  return tags;
}

export function normalizeNotes(value) {
  return limitText(String(value || "").trim(), MAX_NOTES_LENGTH);
}

export function normalizeRating(value) {
  const rating = Math.round(Number(value));
  if (!Number.isFinite(rating) || rating < 0) return 0;
  return Math.min(rating, 5);
}

export function novelFields(input, existing, now) {
  return {
    title: String(input.title || existing?.title || "Untitled Novel").trim(),
    sourceSite: String(input.sourceSite || existing?.sourceSite || getHostname(input.lastReadChapterUrl) || "Unknown source").trim(),
    novelHomeUrl: normalizeUrl(input.novelHomeUrl ?? existing?.novelHomeUrl),
    coverImageUrl: normalizeUrl(input.coverImageUrl ?? existing?.coverImageUrl),
    status: input.status || existing?.status || DEFAULT_STATUS,
    tags: normalizeTags(input.tags ?? existing?.tags),
    notes: normalizeNotes(input.notes ?? existing?.notes),
    rating: normalizeRating(input.rating ?? existing?.rating),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
}

export function changedFields(input, existing) {
  const fields = novelFields(input, existing, existing.updatedAt);
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
    key !== "createdAt" && key !== "updatedAt" && Object.hasOwn(input, key) &&
    JSON.stringify(value) !== JSON.stringify(existing[key] ?? "")));
}
