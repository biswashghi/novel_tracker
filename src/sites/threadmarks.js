import { decodeEntities, pathId } from "./helpers.js";

const threadId = pathId(/^\/threads\/(?:[^/]+\.)?(\d+)\//);
export const threadIdentity = {
  work: threadId,
  chapterAnchor: true,
  chapter(url) {
    if (!threadId(url)) return "";
    const { pathname, hash } = new URL(url);
    if (!/^\/threads\/[^/]+\/(?:(?:1\/)?reader\/)?(?:page-\d+\/?)?$/.test(pathname)) return "";
    return hash.match(/^#post-(\d+)$/)?.[1] || "";
  }
};

export function threadmarks(host) {
  return {
    buildUrl: (id) => "https://" + host + "/threads/" + id + "/threadmarks",
    parse(html, feedUrl) {
      const id = threadId(feedUrl);
      // Only the main story tab. Other categories include omakes and fan art.
      const tab = html
        .split('role="tabpanel" aria-labelledby="threadmark-category-1">')[1]
        ?.split('role="tabpanel"')[0];
      if (!tab || !html.includes("</html>") || /class="pageNav/.test(tab)) return [];
      // XenForo can render a second preview link for the same post.
      const posts = new Set([...tab.matchAll(/\/posts\/(\d+)\/preview-threadmark/g)].map((match) => match[1]));
      const entries = new Map();
      for (const [, href, post, title] of tab.matchAll(
        /<a href="([^"]+)"[^>]*data-preview-url="\/posts\/(\d+)\/preview-threadmark"[^>]*>([^<]+)<\/a>/g
      )) {
        const url = new URL(href, feedUrl);
        if (url.hostname !== host || threadId(url) !== id || threadIdentity.chapter(url) !== post) return [];
        entries.set(post, { key: post, url: url.href, label: decodeEntities(title), publishedAt: "" });
      }
      return entries.size === posts.size ? [...entries.values()] : [];
    }
  };
}
