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
