import { isStorableText } from "./record-text.js";
import { SITES } from "../sites/index.js";

export const CATALOG_BATCH = 12;
export const MAX_SCHEDULE_MS = 7 * 24 * 3600000;
export const MAX_AGE_MS = 6 * 3600000;

export function catalogSource(site, id) {
  const source = SITES.find((candidate) => candidate.id === site)?.newChapters;
  return source?.publicUrl(id) ? source : null;
}

// A compact snapshot has enough keys to locate a bookmark, plus the most
// recent links for sites whose publication order differs from reading order.
export function snapshot(chapters) {
  const keys = chapters.map(({ key }) => key).slice(-5000);
  const recent = chapters.slice(-20).map(({ key, url, label, publishedAt }) => ({ key, url, label, publishedAt }));
  return { keys, recent };
}

export function validSnapshot(value, source, id) {
  const { keys, recent } = value || {};
  if (!Array.isArray(keys) || !keys.length || keys.length > 5000 ||
      !Array.isArray(recent) || recent.length !== Math.min(20, keys.length) ||
      !keys.every((key) => isStorableText(key) && key.length && key.length <= 300) ||
      new Set(keys).size !== keys.length) return false;
  const host = source.host.replace(/^www\./, "");
  return recent.every((chapter, index) => {
    try {
      const { key, url, label, publishedAt } = chapter;
      const link = new URL(url);
      // Some sites use standalone part links. Where a work ID is present,
      // never accept a recommendation for a different work on the same site.
      const work = source.identity.work(url);
      if (work && work !== id) return false;
      return isStorableText(url) && url.length <= 2048 && link.protocol === "https:" &&
        !link.username && !link.password && !link.port && link.hostname.replace(/^www\./, "") === host &&
        isStorableText(label) && label.length <= 512 && isStorableText(publishedAt) && publishedAt.length <= 64 &&
        key === keys.at(index - recent.length) && source.identity.chapter(url) === key;
    } catch {
      return false;
    }
  });
}
