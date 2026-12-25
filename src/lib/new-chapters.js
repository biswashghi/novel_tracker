import { fetchChapters, retryDelay } from "./chapter-fetch.js";
import { CATALOG_BATCH, MAX_AGE_MS, MAX_SCHEDULE_MS, validSnapshot } from "./chapter-catalog.js";
import { parseChapterOrdinal } from "./chapter-ordinal.js";
import { groupLinkedNovels, linkRoot } from "./linked-novels.js";
import { SITES, siteForUrl } from "../sites/index.js";
import { resumePoint } from "../sites/identity.js";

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

// The reader's place: the bookmark, or the chapter Continue resumes when an
// older build left the bookmark on the work's own page.
function bookmarkOf(novel) {
  const resume = resumePoint(novel);
  const ordinal = resume.url === novel.lastReadChapterUrl && novel.lastReadOrdinal !== undefined
    ? novel.lastReadOrdinal : parseChapterOrdinal(resume.label, resume.url);
  return { url: resume.url, ordinal };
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

const BATCH_MS = 3600000;

// New means listed after the furthest chapter read, so going back to reread
// an early chapter doesn't make everything after it new again.
function unreadKeys(novel, source, entry, bookmark) {
  const keys = entry.keys || [];
  const bookmarkKey = source.identity.chapter(bookmark.url);
  const readKeys = new Set((novel.chapterHistory || []).map(({ url }) => source.identity.chapter(url)));
  if (bookmarkKey) readKeys.add(bookmarkKey);
  const first = keys.findIndex((key) => readKeys.has(key));
  if (first < 0) return null;
  const furthest = keys.findLastIndex((key) => readKeys.has(key));
  const recent = new Map((entry.recent || [entry.latest]).map((item) => [item.key || source.identity.chapter(item.url), item]));
  const ordinal = (key) => ordinalOf(recent.get(key));
  let fresh = keys.slice(furthest + 1);
  if (source.ordering === "publication") {
    // A batch can come out of order (Royal Road posted 14.35 a few seconds
    // before 14.34), so an unread chapter listed before the furthest read is
    // new only when it is numbered past it, or, for titles without numbers,
    // came out in its batch. Otherwise the reader skipped it, or left it
    // before "mostly read" counted it, and is caught up.
    const reached = recent.get(keys[furthest]);
    const reachedAt = Date.parse(reached?.publishedAt);
    const readOrdinals = [...recent.keys()].filter((key) => readKeys.has(key)).map(ordinal);
    if (keys.includes(bookmarkKey)) readOrdinals.push(bookmark.ordinal);
    const sameBatch = (key) => Math.abs(Date.parse(recent.get(key)?.publishedAt) - reachedAt) < BATCH_MS;
    fresh = keys.filter((key, index) => {
      if (readKeys.has(key)) return false;
      const later = isPastAll(ordinal(key), readOrdinals);
      // The only chapter in history can itself be the last post in a batch,
      // but a lower number posted later is a new arc restarting its count.
      if (index > furthest) return later !== false || !sameBatch(key);
      if (later !== null) return later;
      return index > first && sameBatch(key);
    });
  }
  // A bookmark newer than this list (read since the last check) is past the
  // listed chapters it outnumbers.
  if (bookmarkKey && !recent.has(bookmarkKey) && !keys.includes(bookmarkKey)) {
    fresh = fresh.filter((key) => isPastAll(ordinal(key), [bookmark.ordinal]) !== false);
  }
  return fresh;
}

// Keep reading order for indexes. Only publication feeds need reordering.
function firstToRead(items, source) {
  if (source.ordering !== "publication") return items[0];
  return items.reduce((first, item) => (isPastAll(ordinalOf(first), [ordinalOf(item)]) === true ? item : first), items[0]);
}

// When the list doesn't reach the chapter after the bookmark, its earliest
// entry would skip the ones in between: continue from the bookmark instead.
function nextToRead(available, count, novel, source) {
  if (count != null && count > available.length) return { ...resumePoint(novel), resume: true };
  return firstToRead(available, source);
}

export function matchesChapterSource(novel, entry) {
  const source = sourceFor(novel);
  if (!source) return false;
  return !entry?.sourceUrl || entry.sourceUrl === source.publicUrl(source.workId(novel));
}

// A null count means a newer release is known but the feed is incomplete.
export function newChapters(novel, entry, previous) {
  const latest = entry?.latest;
  const source = sourceFor(novel);
  if (!latest || !source || !matchesChapterSource(novel, entry)) return null;
  const bookmark = bookmarkOf(novel);
  const fresh = unreadKeys(novel, source, entry, bookmark);
  const seen = previous?.latest && new Set(previous.keys || [source.identity.chapter(previous.latest.url)]);
  const recent = entry.recent || [latest];
  if (fresh) {
    if (!fresh.length) return null;
    const keyOf = (item) => item.key || source.identity.chapter(item.url);
    const unread = new Set(seen ? fresh.filter((key) => !seen.has(key)) : fresh);
    const newest = recent.findLast((item) => unread.has(keyOf(item)));
    if (seen && !newest) return null;
    const freshKeys = new Set(fresh);
    const available = recent.filter((item) => freshKeys.has(keyOf(item)));
    return { count: fresh.length, latest: newest || latest, next: nextToRead(available, fresh.length, novel, source), available };
  }
  if (seen?.has(source.identity.chapter(latest.url))) return null;
  const result = compareOrdinals(bookmark.ordinal, ordinalOf(latest), latest, novel.updatedAt);
  if (!result) return null;
  const available = recent.filter((item) => isPastAll(ordinalOf(item), [bookmark.ordinal]) === true);
  return { ...result, next: nextToRead(available, result.count, novel, source), available };
}

const isFollowedStatus = (status) => status !== "completed" && status !== "dropped";

// A linked record follows its card: dropping the work stops every site's checks.
function followedBy(novels) {
  const byId = new Map(novels.map((novel) => [novel.id, novel]));
  return (novel) => isFollowedStatus((byId.get(linkRoot(novel.id, byId)) || novel).status);
}

/**
 * The new-chapter status for one card: its records, root first, read on
 * different sites. A linked site's release counts only past the furthest
 * chapter read on any of them, because its bookmark is usually stale. The
 * root keeps its own count until another site is read further: then it clears
 * once that site reaches its newest release, and loses an exact count before.
 * The highest release wins, then the earliest.
 */
export function groupNewChapters(group, resultFor) {
  const [root] = group;
  // Its last check stays cached, but a finished or dropped work isn't followed.
  if (!isFollowedStatus(root.status)) return null;
  const read = group.map((novel) => bookmarkOf(novel).ordinal);
  const readElsewhere = read.slice(1);
  let best = null;
  for (const novel of group) {
    const found = resultFor(novel);
    if (!found) continue;
    const ordinal = ordinalOf(found.latest);
    if (novel !== root && isPastAll(ordinal, read) !== true) continue;
    if (novel === root && isPastAll(ordinal, readElsewhere) === false) continue;
    const behind = novel === root && readElsewhere.some((other) => isPastAll(other, [read[0]]) === true);
    const candidate = { ...found, ordinal };
    if (novel !== root || behind) {
      // The source's first unread chapter may already be read on another site.
      const remaining = found.available?.filter((item) => isPastAll(ordinalOf(item), read) === true);
      candidate.next = remaining?.length ? firstToRead(remaining, sourceFor(novel)) : found.latest;
      candidate.count = null;
      if (novel !== root) candidate.source = novel;
    }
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
  for (const novel of novels) {
    if (!matchesChapterSource(novel, next.novels[novel.id])) delete next.novels[novel.id];
  }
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
        checkedAt: now, sourceUrl: source.publicUrl(id), retryAt: now + remaining, keys: hit.keys, recent: hit.recent, latest: hit.recent.at(-1)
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
      next.novels[novel.id] = { ...previous, sourceUrl, failures, retryAt: now + retryDelay(failures - 1) };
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
    .filter((root) => isFollowedStatus(root.status))
    .map(({ linked, ...root }) => {
      const group = [root, ...linked];
      const found = new Map();
      for (const novel of group) {
        const before = previous.novels?.[novel.id];
        const after = next.novels?.[novel.id];
        if (!before?.latest || !after?.latest || !matchesChapterSource(novel, before)) continue;
        const result = newChapters(novel, after, before);
        // Another site in the group already had this chapter last pass.
        const known = group.filter((other) => other !== novel).map((other) => ordinalOf(previous.novels?.[other.id]?.latest));
        if (result && isPastAll(ordinalOf(result.latest), known) !== false) found.set(novel, result);
      }
      const best = groupNewChapters(group, (novel) => found.get(novel));
      return best && { novel: best.source || root, count: best.count, latest: best.latest, next: best.next };
    })
    .filter(Boolean);
}
