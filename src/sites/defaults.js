import { afterBookmark, publicFeed } from "./helpers.js";

// Adapters can slow a source down. The shared scheduler sets the lower
// bounds on spacing and refresh time, and the upper bound on request time.
function policyFor(source, policy) {
  if (!source) {
    if (!policy?.reason) throw new Error("A local-only site needs a reason");
    return Object.freeze({ enabled: false, reason: policy.reason });
  }
  const { minimumMinutes = 60, spacingSeconds = 30, timeoutSeconds = 25, conditional = true } = policy;
  if (![minimumMinutes, spacingSeconds, timeoutSeconds].every(Number.isSafeInteger) ||
      minimumMinutes < 60 || minimumMinutes > 1440 || spacingSeconds < 30 ||
      spacingSeconds > 3600 || timeoutSeconds < 1 || timeoutSeconds > 25 || typeof conditional !== "boolean") {
    throw new Error("Invalid chapter source policy");
  }
  return Object.freeze({ enabled: true, minimumMinutes, spacingSeconds, timeoutSeconds, conditional });
}

const defaultOrdinal = (label, url, parse) => parse(label, url);

export function defineSite({ identity, policy, newChapters, ...site }) {
  const backend = policyFor(newChapters, policy);
  const adapter = {
    ...site,
    identity: Object.freeze({ ordinal: defaultOrdinal, ...identity }),
    backend
  };
  if (newChapters) {
    const { buildUrl, idPattern, homeOnly, ...rules } = newChapters;
    const extract = (novel) => identity.work(novel.novelHomeUrl) ||
      (homeOnly ? "" : identity.work(novel.lastReadChapterUrl));
    adapter.newChapters = Object.freeze({
      newKeys: afterBookmark,
      compare: compareOrdinals,
      ...rules,
      ...publicFeed(extract, buildUrl, idPattern),
      chapterKey: identity.chapter,
      workKey: identity.work,
      policy: backend
    });
  }
  return Object.freeze(adapter);
}

// Fallback for limited feeds that no longer contain the bookmark.
export function compareOrdinals(bookmark, newest, latest, updatedAt) {
  if (bookmark && newest && (bookmark.volume ?? null) === (newest.volume ?? null)) {
    if (newest.chapter === bookmark.chapter && (newest.part ?? 0) > (bookmark.part ?? 0)) return { count: null, latest };
    const count = newest.chapter - bookmark.chapter;
    return count > 0 ? { count, latest } : null;
  }
  if (bookmark?.volume != null && newest?.volume != null) return newest.volume > bookmark.volume ? { count: null, latest } : null;
  return Date.parse(latest.publishedAt) > Date.parse(updatedAt) ? { count: null, latest } : null;
}
