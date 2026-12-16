import { fetchChapters, retryDelay } from "./chapter-fetch.js";
import { CATALOG_BATCH, MAX_AGE_MS, MAX_SCHEDULE_MS, validSnapshot } from "./chapter-catalog.js";
import { parseChapterOrdinal } from "./chapter-ordinal.js";
import { groupLinkedNovels, linkRoot } from "./linked-novels.js";
import { SITES, siteForUrl } from "../sites/index.js";
import { afterBookmark, unreadSinceFirstRead } from "../sites/helpers.js";

// Checks the sites a reader follows for chapters newer than their bookmark.
// The shared catalog supplies public metadata only. Each device retains its
// own polling state and computes unread status against the local library.

export const NEW_CHAPTERS_KEY = "novel-tracker:new-chapters";
export const NEW_CHAPTER_SETTINGS_KEY = "novel-tracker:new-chapter-settings";

export const CHECK_INTERVAL_MS = MAX_AGE_MS;
export const MAX_CHECKS_PER_RUN = CATALOG_BATCH;
export const MAX_CHECKS_PER_HOST = 4;
const REQUEST_SPACING_MS = 1000;

// A site's new-chapters source, from its site.js (src/sites/<id>/site.js).
function sourceFor(novel) {
  const source = siteForUrl(novel.novelHomeUrl || novel.lastReadChapterUrl)?.newChapters;
  return source?.workId(novel) ? source : null;
}

/** Names of the sites checked for new chapters, for the settings caption. */
export const NEW_CHAPTER_SITE_NAMES = Object.freeze(SITES.filter((site) => site.newChapters).map((site) => site.shortName || site.name));

export function canCheckForNewChapters(novel) {
  return Boolean(sourceFor(novel));
}

// Fallback for limited feeds that no longer contain the bookmark.
function compareOrdinals(bookmark, newest, latest, updatedAt) {
  if (bookmark && newest && (bookmark.volume ?? null) === (newest.volume ?? null)) {
    if (newest.chapter === bookmark.chapter && (newest.part ?? 0) > (bookmark.part ?? 0)) return { count: null, latest };
    const count = newest.chapter - bookmark.chapter;
    return count > 0 ? { count, latest } : null;
  }
  if (bookmark?.volume != null && newest?.volume != null) return newest.volume > bookmark.volume ? { count: null, latest } : null;
  return Date.parse(latest.publishedAt) > Date.parse(updatedAt) ? { count: null, latest } : null;
}

function unreadKeys(novel, source, keys) {
  const bookmarkKey = source.identity.chapter(novel.lastReadChapterUrl);
  if (source.ordering === "reading") return afterBookmark({ keys, bookmarkKey });
  const readKeys = new Set((novel.chapterHistory || []).map(({ url }) => source.identity.chapter(url)));
  readKeys.add(bookmarkKey);
  return unreadSinceFirstRead({ keys, readKeys });
}

// A null count means a newer release is known but the feed is incomplete.
export function newChapters(novel, entry, previous) {
  const latest = entry?.latest;
  const source = sourceFor(novel);
  if (!latest || !source) return null;
  const fresh = unreadKeys(novel, source, entry.keys || []);
  const seen = previous && new Set(previous.keys || [source.identity.chapter(previous.latest.url)]);
  if (fresh) {
    if (!fresh.length) return null;
    const unread = new Set(seen ? fresh.filter((key) => !seen.has(key)) : fresh);
    const next = (entry.recent || [latest]).findLast((item) => unread.has(item.key || source.identity.chapter(item.url)));
    if (seen && !next) return null;
    return { count: fresh.length, latest: next || latest };
  }
  if (seen?.has(source.identity.chapter(latest.url))) return null;
  return compareOrdinals(novel.lastReadOrdinal, parseChapterOrdinal(latest.label, latest.url), latest, novel.updatedAt);
}

// A linked record follows its card: dropping the work stops every site's checks.
function followedBy(novels) {
  const byId = new Map(novels.map((novel) => [novel.id, novel]));
  return (novel) => {
    const { status } = byId.get(linkRoot(novel.id, byId)) || novel;
    return status !== "completed" && status !== "dropped";
  };
}

const ordinalOf = (latest) => (latest ? parseChapterOrdinal(latest.label, latest.url) : null);

// Sites agree on chapter numbers only within the same volume. Null when
// nothing compares, so callers decide what an unknown means.
function isPastAll(ordinal, others) {
  if (!ordinal) return null;
  const comparable = others.filter((other) => other && (other.volume ?? null) === (ordinal.volume ?? null));
  if (!comparable.length) return null;
  return comparable.every((other) => ordinal.chapter > other.chapter ||
    (ordinal.chapter === other.chapter && (ordinal.part ?? 0) > (other.part ?? 0)));
}

/**
 * The new-chapter status for one card: its records, root first, read on
 * different sites. The root keeps its own status. A linked site's release
 * counts only past the furthest chapter read on any of them, because its
 * bookmark is usually stale. The highest release wins, then the earliest.
 */
export function groupNewChapters(group, resultFor) {
  const [root] = group;
  const read = group.map((novel) => novel.lastReadOrdinal);
  let best = null;
  for (const novel of group) {
    const found = resultFor(novel);
    if (!found) continue;
    const ordinal = ordinalOf(found.latest);
    if (novel !== root && isPastAll(ordinal, read) !== true) continue;
    const candidate = novel === root ? { ...found, ordinal } : { count: null, latest: found.latest, ordinal, source: novel };
    if (!best) {
      best = candidate;
      continue;
    }
    const ahead = isPastAll(ordinal, [best.ordinal]);
    const tie = ahead === false && isPastAll(best.ordinal, [ordinal]) === false;
    const earlier = Date.parse(found.latest.publishedAt) < Date.parse(best.latest.publishedAt);
    if (ahead || (tie && earlier)) best = candidate;
  }
  return best;
}

/** Cards in the library with new chapters: a linked group counts once. */
export function countCardsWithNewChapters(novels, resultFor) {
  return groupLinkedNovels(novels).filter(({ linked, ...root }) => groupNewChapters([root, ...linked], resultFor)).length;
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
  const isFollowed = followedBy(novels);
  const due = novels
    .filter(isFollowed)
    .map((novel) => {
      const entry = next.novels[novel.id];
      const dueAt = entry?.retryAt ?? ((entry?.checkedAt || 0) + CHECK_INTERVAL_MS);
      return { novel, source: sourceFor(novel), dueAt };
    })
    .filter(({ source, dueAt }) => source && dueAt <= now)
    .sort((left, right) => {
      // Let healthy hosts go first even when a catalog miss would otherwise
      // keep a blocked host at the head of every batch.
      const blocked = (item) => Number((next.hosts[item.source.host]?.retryAt || 0) > now);
      return blocked(left) - blocked(right) || left.dueAt - right.dueAt;
    });

  const perHost = new Map();
  const batch = [];
  for (const item of due) {
    const { host } = item.source;
    if ((perHost.get(host) || 0) >= MAX_CHECKS_PER_HOST || (!lookup && next.hosts[host]?.retryAt > now)) continue;
    perHost.set(host, (perHost.get(host) || 0) + 1);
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
    const lifetime = hit?.lifetimeMs ?? MAX_AGE_MS;
    if (hit && Number.isFinite(lifetime) && lifetime <= MAX_SCHEDULE_MS &&
        Number.isFinite(hit.ageMs) && hit.ageMs >= 0 && hit.ageMs < lifetime && validSnapshot(hit, source, id)) {
      // Revisit the shared cache at least every six hours, even for dormant works.
      const remaining = Math.min(CHECK_INTERVAL_MS, lifetime - hit.ageMs);
      next.novels[novel.id] = {
        checkedAt: now, retryAt: now + remaining, keys: hit.keys, recent: hit.recent, latest: hit.recent.at(-1)
      };
      continue;
    }
    if (next.hosts[source.host]?.retryAt > now) continue;
    if (checks) await wait(REQUEST_SPACING_MS);
    checks += 1;

    const previous = next.novels[novel.id];
    const sourceUrl = source.publicUrl(id);
    const cached = previous?.sourceUrl === sourceUrl ? previous : null;
    const result = await fetchChapters(source, id, fetchImpl, {
      etag: cached?.etag, modified: cached?.lastModified, snapshot: cached?.latest && cached
    });
    const { outcome, data } = result;
    if (data) {
      next.hosts[source.host] = {};
      next.novels[novel.id] = {
        checkedAt: now, sourceUrl, etag: result.etag || "", lastModified: result.modified || "",
        keys: data.keys, recent: data.recent, latest: data.latest || data.recent.at(-1)
      };
    } else if (outcome === "gone") {
      next.novels[novel.id] = { checkedAt: now, sourceUrl, keys: [], latest: null };
    } else if (outcome === "layout") {
      // An individual page can be malformed while other works are healthy.
      const failures = (previous?.failures || 0) + 1;
      next.novels[novel.id] = { ...previous, failures, retryAt: now + retryDelay(failures - 1) };
    } else {
      const failures = (next.hosts[source.host]?.failures || 0) + 1;
      next.hosts[source.host] = { failures, retryAt: now + retryDelay(failures - 1, result.retryMs) };
    }
  }
  return next;
}

/**
 * Announce newly seen unread keys, including insertions before the feed tail.
 * A novel's first check announces nothing, or turning checks on would flood.
 */
export function chaptersToAnnounce(novels, previous = {}, next = {}) {
  return groupLinkedNovels(novels)
    .map(({ linked, ...root }) => {
      const group = [root, ...linked];
      const found = new Map();
      for (const novel of group) {
        const before = previous.novels?.[novel.id];
        const after = next.novels?.[novel.id];
        if (!before?.latest || !after?.latest) continue;
        const result = newChapters(novel, after, before);
        // Another site in the group already had this chapter last pass.
        const known = group.filter((other) => other !== novel).map((other) => ordinalOf(previous.novels?.[other.id]?.latest));
        if (result && isPastAll(ordinalOf(result.latest), known) !== false) found.set(novel, result);
      }
      const best = groupNewChapters(group, (novel) => found.get(novel));
      return best && { novel: best.source || root, count: best.count, latest: best.latest };
    })
    .filter(Boolean);
}
