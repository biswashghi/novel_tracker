import { byDate, decodeEntities, idFrom, pathMatch, unreadSinceFirstRead } from "../helpers.js";

export function parseFeed(xml) {
  const chapters = [];
  for (const [, item] of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = (name) => decodeEntities(item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
    const url = field("link");
    const key = pathMatch(url, /\/chapter\/(\d+)/)?.[1];
    if (!key) continue;
    const published = Date.parse(field("pubDate"));
    chapters.push({ key, url, label: field("title"), publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : "" });
  }
  return chapters.sort(byDate);
}

export default {
  id: "royalroad",
  name: "Royal Road",
  hosts: ["royalroad.com"],
  newChapters: {
    // Per-fiction RSS: the last ten posts.
    feedUrl: (novel) => {
      const id = idFrom(novel, /^\/fiction\/(\d+)/);
      return id && `https://www.royalroad.com/fiction/syndication/${id}`;
    },
    chapterKey: (url) => pathMatch(url, /\/chapter\/(\d+)/)?.[1] || "",
    parse: parseFeed,
    // The feed is in publish order, which isn't always reading order.
    newKeys: unreadSinceFirstRead
  }
};
