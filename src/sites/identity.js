import { siteForUrl } from "./index.js";

// Use strong identifiers only where the adapter can resolve both records.
// Missing/ambiguous data (e.g. creator posts) retains legacy matching.
function work(record) {
  const home = record?.novelHomeUrl;
  const chapter = record?.lastReadChapterUrl;
  const homeSite = siteForUrl(home);
  const chapterSite = siteForUrl(chapter);
  const site = homeSite || chapterSite;
  if (!site || (homeSite && chapterSite && homeSite !== chapterSite)) return null;
  const id = (homeSite && site.identity.work(home)) || (chapterSite && site.identity.work(chapter));
  return id ? { site, id } : null;
}

export function sameSiteWork(left, right) {
  const a = work(left);
  const b = work(right);
  if (!a || !b || a.site !== b.site) return null;
  return a.id === b.id;
}

export function isSiteChapter(url) {
  return Boolean(siteForUrl(url)?.identity.chapter(url));
}
