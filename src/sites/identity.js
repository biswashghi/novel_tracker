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

// Generic heuristics are for unsupported hosts only. A rejected route on a
// supported site must never become a chapter because of its title or slug.
export function classifyPage(record) {
  if (record?.isChapterPage === false || record?.autoProgressReady === false) return "navigation";
  const url = record?.lastReadChapterUrl;
  const site = siteForUrl(url);
  if (!site) return "unsupported";
  if (site.identity.chapter(url) || site.identity.oneShot?.(url)) return "chapter";
  return url === record.novelHomeUrl ? "novel" : "unknown";
}

// Forum posts on the same thread page have distinct bookmarks.
export function stripPageAnchor(url) {
  if (!url.hash) return;
  const identity = siteForUrl(url)?.identity;
  if (!identity?.chapterAnchor || !identity.chapter(url)) url.hash = "";
}
