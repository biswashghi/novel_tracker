// Shared by the sites' new-chapter sources (site.js). Pure functions only:
// these run in the background, the build and the tests.

export function pathMatch(url, pattern) {
  try {
    return new URL(url).pathname.match(pattern);
  } catch {
    return null;
  }
}

/** A path capture from the novel's page, or else from its current chapter. */
export function idFrom(novel, pattern) {
  return pathMatch(novel.novelHomeUrl, pattern)?.[1] || pathMatch(novel.lastReadChapterUrl, pattern)?.[1] || "";
}

export function decodeEntities(text) {
  return String(text || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, "\"")
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

export const byDate = (left, right) => Date.parse(left.publishedAt || 0) - Date.parse(right.publishedAt || 0);

// How a site's list says which chapters are new. Each takes the list's keys
// in its own order, the bookmark's key and every key the reader has read, and
// returns the new keys, or null when the list doesn't reach the reader's place.

/** For lists in reading order (AO3, Wattpad): everything after the bookmark. */
export function afterBookmark({ keys, bookmarkKey }) {
  const position = bookmarkKey ? keys.lastIndexOf(bookmarkKey) : -1;
  return position < 0 ? null : keys.slice(position + 1);
}

/**
 * For lists in publish order, where a batch can come out of order (Royal
 * Road's feed: 14.35 a few seconds before 14.34): every chapter not yet read
 * after the first one in the list the reader has read.
 */
export function unreadSinceFirstRead({ keys, readKeys }) {
  const first = keys.findIndex((key) => readKeys.has(key));
  return first < 0 ? null : keys.slice(first + 1).filter((key) => !readKeys.has(key));
}
