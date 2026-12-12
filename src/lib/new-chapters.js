import { parseChapterOrdinal } from "./chapter-ordinal.js";

// Checks the sites a reader follows for chapters newer than their bookmark.
// Results stay on this device: polling times differ per device, and syncing
// them would only make devices overwrite each other.

export const NEW_CHAPTERS_KEY = "novel-tracker:new-chapters";
export const NEW_CHAPTER_SETTINGS_KEY = "novel-tracker:new-chapter-settings";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
export const CHECK_INTERVAL_MS = 6 * HOUR_MS;
export const MAX_CHECKS_PER_RUN = 12;
export const MAX_CHECKS_PER_HOST = 4;
const BACKOFF_BASE_MS = 15 * MINUTE_MS;
const BACKOFF_MAX_MS = 24 * HOUR_MS;
const REQUEST_SPACING_MS = 1000;
const MAX_KEYS = 5000;

function pathMatch(url, pattern) {
  try {
    return new URL(url).pathname.match(pattern);
  } catch {
    return null;
  }
}

function decodeEntities(text) {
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

const byDate = (left, right) => Date.parse(left.publishedAt || 0) - Date.parse(right.publishedAt || 0);

export function parseRoyalRoadFeed(xml) {
  const chapters = [];
  for (const [, item] of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = (name) => decodeEntities(item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
    const url = field("link");
    const key = pathMatch(url, /\/chapter\/(\d+)/)?.[1];
    if (!key) continue;
    const published = Date.parse(field("pubDate"));
    chapters.push({ key, url, label: field("title"), publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : "" });
  }
  return chapters.sort(byDate);
}

export function parseAo3Index(html) {
  const chapters = [];
  const pattern = /<li><a href="(\/works\/\d+\/chapters\/(\d+))">([\s\S]*?)<\/a>\s*<span class="datetime">\((\d{4}-\d{2}-\d{2})\)<\/span>/g;
  for (const [, path, key, label, date] of String(html).matchAll(pattern)) {
    chapters.push({ key, url: `https://archiveofourown.org${path}`, label: decodeEntities(label), publishedAt: `${date}T00:00:00.000Z` });
  }
  return chapters;
}

export function parseWattpadParts(json) {
  let story;
  try {
    story = JSON.parse(json);
  } catch {
    return [];
  }
  return (Array.isArray(story?.parts) ? story.parts : [])
    .filter((part) => part?.id && part.url)
    .map((part) => ({ key: String(part.id), url: part.url, label: String(part.title || ""), publishedAt: part.createDate || "" }));
}

// The novel page embeds its newest chapter as JSON; only that one is listed,
// so a reader further back is counted by chapter number.
export function parseWuxiaworldNovel(html, novelSlug) {
  const text = String(html);
  const start = text.indexOf("\"latestChapter\":{");
  if (start < 0) return [];
  let depth = 0;
  let end = start + "\"latestChapter\":".length;
  for (let index = end, inString = false; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === "\"") inString = false;
    } else if (char === "\"") inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) {
      end = index + 1;
      break;
    }
  }
  let latest;
  try {
    latest = JSON.parse(text.slice(start + "\"latestChapter\":".length, end));
  } catch {
    return [];
  }
  if (!latest?.slug) return [];
  const seconds = Number(latest.publishedAt?.seconds);
  return [{
    key: latest.slug,
    url: `https://www.wuxiaworld.com/novel/${novelSlug}/${latest.slug}`,
    label: String(latest.name || ""),
    publishedAt: Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : ""
  }];
}

const idFrom = (novel, pattern) =>
  pathMatch(novel.novelHomeUrl, pattern)?.[1] || pathMatch(novel.lastReadChapterUrl, pattern)?.[1] || "";

const SOURCES = [
  {
    name: "royalroad.com",
    host: /(^|\.)royalroad\.com$/,
    feedUrl: (novel) => {
      const id = idFrom(novel, /^\/fiction\/(\d+)/);
      return id && `https://www.royalroad.com/fiction/syndication/${id}`;
    },
    chapterKey: (url) => pathMatch(url, /\/chapter\/(\d+)/)?.[1] || "",
    parse: parseRoyalRoadFeed
  },
  {
    name: "archiveofourown.org",
    host: /(^|\.)archiveofourown\.org$/,
    feedUrl: (novel) => {
      const id = idFrom(novel, /\/works\/(\d+)/);
      return id && `https://archiveofourown.org/works/${id}/navigate`;
    },
    chapterKey: (url) => pathMatch(url, /\/chapters\/(\d+)/)?.[1] || "",
    parse: parseAo3Index
  },
  {
    name: "wuxiaworld.com",
    host: /(^|\.)wuxiaworld\.com$/,
    feedUrl: (novel) => {
      const slug = idFrom(novel, /^\/novel\/([^/]+)/);
      return slug && `https://www.wuxiaworld.com/novel/${slug}`;
    },
    chapterKey: (url) => pathMatch(url, /^\/novel\/[^/]+\/([^/]+)/)?.[1] || "",
    parse: (body, feedUrl) => parseWuxiaworldNovel(body, feedUrl.split("/").pop())
  },
  {
    name: "wattpad.com",
    host: /(^|\.)wattpad\.com$/,
    feedUrl: (novel) => {
      const id = pathMatch(novel.novelHomeUrl, /^\/story\/(\d+)/)?.[1];
      return id && `https://www.wattpad.com/api/v3/stories/${id}?fields=parts(id,title,url,createDate)`;
    },
    chapterKey: (url) => pathMatch(url, /^\/(\d+)-/)?.[1] || "",
    parse: parseWattpadParts
  }
];

function sourceFor(novel) {
  let hostname = "";
  try {
    hostname = new URL(novel.novelHomeUrl || novel.lastReadChapterUrl).hostname;
  } catch {
    return null;
  }
  const source = SOURCES.find((candidate) => candidate.host.test(hostname));
  return source?.feedUrl(novel) ? source : null;
}

export function canCheckForNewChapters(novel) {
  return Boolean(sourceFor(novel));
}

/**
 * `{ count, latest }` when the site has chapters past the reader's bookmark,
 * with `count` null when there are some but how many isn't known; else null.
 */
export function newChapters(novel, entry) {
  const latest = entry?.latest;
  const source = sourceFor(novel);
  if (!latest || !source) return null;
  const readKey = source.chapterKey(novel.lastReadChapterUrl);
  const position = readKey ? (entry.keys || []).lastIndexOf(readKey) : -1;
  if (position >= 0) {
    const count = entry.keys.length - 1 - position;
    return count > 0 ? { count, latest } : null;
  }
  // Royal Road's feed holds the last ten posts; a reader further back is
  // compared by chapter number, then by date.
  const read = novel.lastReadOrdinal;
  const newest = parseChapterOrdinal(latest.label, latest.url);
  if (read && newest && (read.volume ?? null) === (newest.volume ?? null)) {
    const count = newest.chapter - read.chapter;
    return count > 0 ? { count, latest } : null;
  }
  return Date.parse(latest.publishedAt) > Date.parse(novel.updatedAt) ? { count: null, latest } : null;
}

function isFollowed(novel) {
  return novel.status !== "completed" && novel.status !== "dropped";
}

/**
 * One polling pass. Checks the novels least recently checked, a few per site,
 * and returns the next cache. A failing site is left alone for a growing
 * interval, so a site that rate-limits or blocks us isn't hammered.
 */
export async function checkNewChapters({ novels, cache = {}, now = Date.now(), fetchImpl, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const library = new Set(novels.map((novel) => novel.id));
  const next = {
    novels: Object.fromEntries(Object.entries(cache.novels || {}).filter(([id]) => library.has(id))),
    hosts: { ...cache.hosts }
  };
  const due = novels
    .filter(isFollowed)
    .map((novel) => ({ novel, source: sourceFor(novel), checkedAt: next.novels[novel.id]?.checkedAt || 0 }))
    .filter(({ source, checkedAt }) => source && now - checkedAt >= CHECK_INTERVAL_MS)
    .sort((left, right) => left.checkedAt - right.checkedAt);

  const perHost = new Map();
  let checks = 0;
  for (const { novel, source } of due) {
    if (checks >= MAX_CHECKS_PER_RUN) break;
    if ((next.hosts[source.name]?.retryAt || 0) > now || (perHost.get(source.name) || 0) >= MAX_CHECKS_PER_HOST) continue;
    if (checks) await wait(REQUEST_SPACING_MS);
    perHost.set(source.name, (perHost.get(source.name) || 0) + 1);
    checks += 1;

    const previous = next.novels[novel.id];
    const url = source.feedUrl(novel);
    const headers = {};
    if (previous?.sourceUrl === url && previous.etag) headers["if-none-match"] = previous.etag;
    if (previous?.sourceUrl === url && previous.lastModified) headers["if-modified-since"] = previous.lastModified;
    let response = null;
    try {
      response = await fetchImpl(url, { headers, credentials: "omit", redirect: "follow" });
    } catch {
      response = null;
    }

    if (response?.status === 304) {
      next.hosts[source.name] = {};
      next.novels[novel.id] = { ...previous, checkedAt: now };
    } else if (response?.ok) {
      next.hosts[source.name] = {};
      const chapters = source.parse(await response.text(), url);
      const latest = chapters.at(-1);
      next.novels[novel.id] = {
        checkedAt: now,
        sourceUrl: url,
        etag: response.headers?.get?.("etag") || "",
        lastModified: response.headers?.get?.("last-modified") || "",
        keys: chapters.map((chapter) => chapter.key).slice(-MAX_KEYS),
        latest: latest ? { url: latest.url, label: latest.label, publishedAt: latest.publishedAt } : null
      };
    } else if (response && response.status >= 400 && response.status < 500 && ![403, 408, 429].includes(response.status)) {
      // Gone or private: nothing to show, and no reason to ask again soon.
      next.novels[novel.id] = { checkedAt: now, sourceUrl: url, keys: [], latest: null };
    } else {
      const failures = (next.hosts[source.name]?.failures || 0) + 1;
      next.hosts[source.name] = { failures, retryAt: now + Math.min(BACKOFF_BASE_MS * 2 ** (failures - 1), BACKOFF_MAX_MS) };
    }
  }
  return next;
}

/**
 * Novels whose newest chapter changed in this pass and is past the bookmark.
 * A novel's first check announces nothing, or turning checks on would flood.
 */
export function chaptersToAnnounce(novels, previous = {}, next = {}) {
  return novels
    .map((novel) => {
      const before = previous.novels?.[novel.id];
      const after = next.novels?.[novel.id];
      if (!before?.latest || !after?.latest || before.latest.url === after.latest.url) return null;
      const found = newChapters(novel, after);
      return found ? { novel, ...found } : null;
    })
    .filter(Boolean);
}
