import { parseChapterOrdinal } from "./chapter-ordinal.js";
import { SITES } from "../sites/index.js";
import { afterBookmark } from "../sites/helpers.js";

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
const RECENT_CHAPTERS = 20;

// A site's new-chapters source, from its site.js (src/sites/<id>/site.js).
function sourceFor(novel) {
  let hostname = "";
  try {
    hostname = new URL(novel.novelHomeUrl || novel.lastReadChapterUrl).hostname;
  } catch {
    return null;
  }
  const site = SITES.find((candidate) => candidate.newChapters && candidate.hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)));
  return site?.newChapters.feedUrl(novel) ? { name: site.hosts[0], ...site.newChapters } : null;
}

/** Names of the sites checked for new chapters, for the settings caption. */
export const NEW_CHAPTER_SITE_NAMES = Object.freeze(SITES.filter((site) => site.newChapters).map((site) => site.shortName || site.name));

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
  const readKeys = new Set(
    [novel.lastReadChapterUrl, ...(novel.chapterHistory || []).map((event) => event.url)]
      .map((url) => source.chapterKey(url))
      .filter(Boolean)
  );
  const fresh = (source.newKeys || afterBookmark)({
    keys: entry.keys || [],
    bookmarkKey: source.chapterKey(novel.lastReadChapterUrl),
    readKeys
  });
  if (fresh) {
    if (!fresh.length) return null;
    const unread = new Set(fresh);
    // Link the newest chapter still unread, which needn't be the newest.
    const next = (entry.recent || []).filter((chapter) => unread.has(chapter.key)).at(-1) || latest;
    return { count: fresh.length, latest: next };
  }
  // The list doesn't reach the reader's place (Royal Road's feed holds the
  // last ten posts): compare by chapter number, then by date.
  const bookmark = novel.lastReadOrdinal;
  const newest = parseChapterOrdinal(latest.label, latest.url);
  if (bookmark && newest && (bookmark.volume ?? null) === (newest.volume ?? null)) {
    const count = newest.chapter - bookmark.chapter;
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
        // Enough to link the newest chapter still unread, not just the newest.
        recent: chapters.slice(-RECENT_CHAPTERS).map(({ key, url, label, publishedAt }) => ({ key, url, label, publishedAt })),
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
