// Shared by the sites' new-chapter sources (site.js). Pure functions only:
// these run in the background, the build and the tests.

export function pathMatch(url, pattern) {
  try {
    return new URL(url).pathname.match(pattern);
  } catch {
    return null;
  }
}

// One malformed reference must not fail the whole feed.
const codePoint = (value) => (Number.isInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : "\uFFFD");

export function decodeEntities(text) {
  return String(text || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => codePoint(Number(code)))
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
export function publicFeed(identity, { buildUrl, parse, homeOnly, ordering = "reading", idPattern = /^[1-9]\d{0,19}$/ }) {
  if (!["reading", "publication"].includes(ordering)) throw new Error("Invalid chapter ordering");
  const valid = (id) => typeof id === "string" && idPattern.test(id);
  const workId = (novel) => {
    const id = identity.work(novel.novelHomeUrl) || (homeOnly ? "" : identity.work(novel.lastReadChapterUrl));
    return valid(id) ? id : "";
  };
  const publicUrl = (id) => valid(id) ? buildUrl(id) : "";
  return { workId, publicUrl, parse, ordering };
}

export const PUBLIC_SLUG = /^[a-z0-9][a-z0-9_-]{0,159}$/i;

// Never treat a recommended book or the "read first" button as latest.
export function latestLink(html, feedUrl, marker, pathPrefix) {
  const start = html.indexOf("<div " + marker + ">");
  if (start < 0) return [];
  // ReadNovelFull nests several divs inside the release box. Stop at its
  // matching close even if the box is empty and a read-first link follows.
  const box = html.slice(start, start + 8192);
  let depth = 0;
  let end = 0;
  for (const tag of box.matchAll(/<\/?div\b[^>]*>/gi)) {
    depth += tag[0][1] === "/" ? -1 : 1;
    if (!depth) {
      end = tag.index;
      break;
    }
  }
  const links = [...box.slice(0, end).matchAll(/<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/gi)];
  if (links.length !== 1) return [];
  const [link] = links;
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

/** A query parameter, for sites that keep IDs out of the path, on a path that matches. */
export function queryId(pattern, name) {
  return (url) => (pathMatch(url, pattern) ? new URL(url).searchParams.get(name) || "" : "");
}

// Sites with arbitrary chapter slugs also put navigation pages at this depth.
export function chapterPath(pattern) {
  const extract = pathId(pattern);
  return (url) => {
    const key = extract(url);
    return /(?:^|\/)(?:reviews?|comments?|catalog|chapters|index|author(?:-notes)?|login|forum|bookmarks|ratings|about|toc|settings|profile|discussion|updates|news|characters|details|subscribe|navigate)(?:\.html)?$/i.test(key) ? "" : key;
  };
}

// Only accept the site's marked chapter anchors for this book. Navigation,
// recommendations, foreign hosts and duplicate links are not releases.
export function chapterLinks(html, feedUrl, marker, route) {
  const home = new URL(feedUrl);
  const work = home.pathname.split("/").filter(Boolean).pop().replace(/\.html$/, "");
  const entries = new Map();
  for (const [, attrs, text] of html.matchAll(/<a\b([^>]{1,2048})>([\s\S]{1,512}?)<\/a>/gi)) {
    if (!marker.test(attrs)) continue;
    const href = attrs.match(/\shref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    let link;
    try {
      link = new URL(href, home);
    } catch {
      continue;
    }
    if (link.origin !== home.origin || link.username || link.password) continue;
    const match = link.pathname.match(route);
    if (!match || match[1] !== work) continue;
    const key = match[2];
    const label = decodeEntities(text.replace(/<[^>]*>/g, "")).trim();
    if (label && !entries.has(key)) entries.set(key, { key, url: link.origin + link.pathname, label, publishedAt: "" });
  }
  return [...entries.values()];
}
