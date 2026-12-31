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

export function isChapterUrl(site, url) {
  return Boolean(site.identity.chapter(url) || site.identity.oneShot?.(url));
}

// Generic heuristics are for unsupported hosts only. A rejected route on a
// supported site must never become a chapter because of its title or slug.
export function classifyPage(record) {
  if (record?.isChapterPage === false || record?.autoProgressReady === false) return "navigation";
  const url = record?.lastReadChapterUrl;
  const site = siteForUrl(url);
  if (!site) return "unsupported";
  if (isChapterUrl(site, url)) return "chapter";
  return url === record.novelHomeUrl ? "novel" : "unknown";
}

// Forum posts on the same thread page have distinct bookmarks.
export function stripPageAnchor(url) {
  if (!url.hash) return;
  const identity = siteForUrl(url)?.identity;
  if (!identity?.chapterAnchor || !identity.chapter(url)) url.hash = "";
}

// Normalize the host and path consistently for sync identity and navigation.
export function urlKey(value) {
  try {
    const url = new URL(value);
    return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return "";
  }
}

// Work pages and their indexes can change slug or depth. Require the same
// work ID unless the address matches the saved home directly. A one-shot
// and an anchored forum post can both be chapters on the work's own page.
export function isWorkNavigation(url, homeUrl) {
  const site = siteForUrl(url);
  if (!site || isChapterUrl(site, url)) return false;
  if (urlKey(url) === urlKey(homeUrl)) return true;
  const id = site.identity.work(url);
  return Boolean(id) && siteForUrl(homeUrl) === site && site.identity.work(homeUrl) === id;
}

/**
 * Where Continue opens. Older builds could move a bookmark to the work's own
 * page; the newest chapter read before that is the real place to resume.
 */
export function resumePoint(novel) {
  const url = novel?.lastReadChapterUrl || "";
  const bookmark = { url, label: novel?.lastReadChapterLabel || "" };
  if (!isWorkNavigation(url, novel?.novelHomeUrl)) return bookmark;
  const site = siteForUrl(url);
  const workId = site.identity.work(novel.novelHomeUrl);
  const chapter = (novel.chapterHistory || []).findLast((entry) => {
    if (siteForUrl(entry.url) !== site || !site.identity.chapter(entry.url)) return false;
    // Some sites use standalone chapter URLs with no work ID.
    const id = site.identity.work(entry.url);
    return !workId || !id || id === workId;
  });
  return chapter ? { url: chapter.url, label: chapter.label || "" } : bookmark;
}
