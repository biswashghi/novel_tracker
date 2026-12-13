import { CATALOG_BATCH, MAX_AGE_MS, snapshot, validSnapshot } from "./chapter-catalog.js";
import { parseChapterOrdinal } from "./chapter-ordinal.js";
import { SITES, siteForUrl } from "../sites/index.js";
import { afterBookmark } from "../sites/helpers.js";

// Checks the sites a reader follows for chapters newer than their bookmark.
// The shared catalog supplies public metadata only. Each device retains its
// own polling state and computes unread status against the local library.

export const NEW_CHAPTERS_KEY = "novel-tracker:new-chapters";
export const NEW_CHAPTER_SETTINGS_KEY = "novel-tracker:new-chapter-settings";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
export const CHECK_INTERVAL_MS = MAX_AGE_MS;
export const MAX_CHECKS_PER_RUN = CATALOG_BATCH;
export const MAX_CHECKS_PER_HOST = 4;
const BACKOFF_BASE_MS = 15 * MINUTE_MS;
const BACKOFF_MAX_MS = 24 * HOUR_MS;
const REQUEST_SPACING_MS = 1000;

// A site's new-chapters source, from its site.js (src/sites/<id>/site.js).
function sourceFor(novel) {
  const site = siteForUrl(novel.novelHomeUrl || novel.lastReadChapterUrl);
  return site?.newChapters?.feedUrl(novel) ? { site: site.id, name: site.hosts[0], ...site.newChapters } : null;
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
  const readKeys = source.newKeys !== afterBookmark ? new Set(
    [novel.lastReadChapterUrl, ...(novel.chapterHistory || []).map((event) => event.url)]
      .map((url) => source.chapterKey(url))
      .filter(Boolean)
  ) : undefined;
  const fresh = source.newKeys({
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
  return source.compare(novel.lastReadOrdinal, parseChapterOrdinal(latest.label, latest.url), latest, novel.updatedAt);
}

function isFollowed(novel) {
  return novel.status !== "completed" && novel.status !== "dropped";
}

/**
 * One polling pass. Checks the novels least recently checked, a few per site,
 * and returns the next cache. A failing site is left alone for a growing
 * interval, so a site that rate-limits or blocks us isn't hammered.
 */
export async function checkNewChapters({ novels, cache = {}, now = Date.now(), fetchImpl, lookup, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const library = new Set(novels.map((novel) => novel.id));
  const next = {
    novels: Object.fromEntries(Object.entries(cache.novels || {}).filter(([id]) => library.has(id))),
    hosts: { ...cache.hosts }
  };
  const due = novels
    .filter(isFollowed)
    .map((novel) => ({ novel, source: sourceFor(novel), checkedAt: next.novels[novel.id]?.checkedAt || 0 }))
    .filter(({ source, checkedAt }) => source && now - checkedAt >= CHECK_INTERVAL_MS)
    .sort((left, right) => {
      // Let healthy hosts go first even when a catalog miss would otherwise
      // keep a blocked host at the head of every batch.
      const blocked = (item) => Number((next.hosts[item.source.name]?.retryAt || 0) > now);
      return blocked(left) - blocked(right) || left.checkedAt - right.checkedAt;
    });

  const perHost = new Map();
  const batch = [];
  for (const item of due) {
    const { name } = item.source;
    if ((perHost.get(name) || 0) >= MAX_CHECKS_PER_HOST || (!lookup && next.hosts[name]?.retryAt > now)) continue;
    perHost.set(name, (perHost.get(name) || 0) + 1);
    batch.push(item);
    if (batch.length === MAX_CHECKS_PER_RUN) break;
  }
  let results = [];
  if (lookup && batch.length) {
    try {
      const works = batch.map(({ source, novel }) => ({ site: source.site, id: source.workId(novel) }));
      const response = await lookup(works);
      if (Array.isArray(response?.results)) results = response.results;
    } catch {
      // Offline, signed out, or still running an older API.
    }
  }
  let checks = 0;
  for (const { novel, source } of batch) {
    const id = source.workId(novel);
    const hit = results.find((item) => item?.site === source.site && item.id === id);
    if (hit && Number.isFinite(hit.ageMs) && hit.ageMs >= 0 && hit.ageMs < MAX_AGE_MS && validSnapshot(hit, source, id)) {
      next.novels[novel.id] = {
        checkedAt: now - hit.ageMs, verifiedAt: now - hit.ageMs, keys: hit.keys, recent: hit.recent, latest: hit.recent.at(-1)
      };
      continue;
    }
    if (next.hosts[source.name]?.retryAt > now) continue;
    if (checks) await wait(REQUEST_SPACING_MS);
    checks += 1;

    const previous = next.novels[novel.id];
    const url = source.feedUrl(novel);
    const headers = {};
    if (source.policy.conditional && previous?.sourceUrl === url && previous.etag) headers["if-none-match"] = previous.etag;
    if (source.policy.conditional && previous?.sourceUrl === url && previous.lastModified) headers["if-modified-since"] = previous.lastModified;
    let response = null;
    try {
      response = await fetchImpl(url, { headers, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(source.policy.timeoutSeconds * 1000) });
    } catch {
      response = null;
    }

    let data;
    if (response?.ok) {
      try {
        data = snapshot(source.parse(await response.text(), url));
      } catch {
        // A broken layout must not erase a good result or abort the batch.
      }
    }
    if (response?.status === 304 && previous?.latest) {
      next.hosts[source.name] = {};
      next.novels[novel.id] = { ...previous, checkedAt: now, verifiedAt: now };
    } else if (validSnapshot(data, source, id)) {
      next.hosts[source.name] = {};
      next.novels[novel.id] = {
        checkedAt: now, verifiedAt: now, sourceUrl: url,
        etag: response.headers?.get?.("etag") || "",
        lastModified: response.headers?.get?.("last-modified") || "",
        ...data, latest: data.recent.at(-1)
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
