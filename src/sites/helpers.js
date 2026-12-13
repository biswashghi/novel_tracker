// Shared by the sites' new-chapter sources (site.js). Pure functions only:
// these run in the background, the build and the tests.

export function pathMatch(url, pattern) {
  try {
    return new URL(url).pathname.match(pattern);
  } catch {
    return null;
  }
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

// Only a public identifier crosses the catalog boundary. Both fetchers build
// the same URL from a site-owned template, never from a submitted URL.
export function publicFeed(extract, build, pattern = /^[1-9]\d{0,19}$/) {
  const valid = (id) => typeof id === "string" && pattern.test(id);
  const workId = (novel) => {
    const id = extract(novel);
    return valid(id) ? id : "";
  };
  const publicUrl = (id) => valid(id) ? build(id) : "";
  return { workId, publicUrl, feedUrl: (novel) => publicUrl(workId(novel)) };
}

export const PUBLIC_SLUG = /^[a-z0-9][a-z0-9_-]{0,159}$/i;

// Never treat a recommended book or the "read first" button as latest.
export function latestLink(html, feedUrl, marker, pathPrefix) {
  const start = html.indexOf(marker);
  if (start < 0) return [];
  const link = html.slice(start, start + 1024).match(/<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/i);
  if (!link) return [];
  const url = new URL(link[1], feedUrl);
  if (url.origin !== new URL(feedUrl).origin || !url.pathname.startsWith(pathPrefix)) return [];
  const key = url.pathname.replace(/\/$/, "");
  if (!key.slice(pathPrefix.length) || key.slice(pathPrefix.length).includes("/")) return [];
  return [{ key, url: url.origin + url.pathname, label: decodeEntities(link[2]), publishedAt: "" }];
}

/** First captured identifier, ignoring query parameters and anchors. */
export function pathId(pattern) {
  return (url) => pathMatch(url, pattern)?.[1] || "";
}

// Sites with arbitrary chapter slugs also put navigation pages at this depth.
export function chapterPath(pattern) {
  const extract = pathId(pattern);
  return (url) => {
    const key = extract(url);
    return /(?:^|\/)(?:reviews|comments|catalog|chapters|index)$/i.test(key) ? "" : key;
  };
}
