import { byDate, decodeEntities, pathId } from "../helpers.js";

const episode = pathId(/^\/episode\/(\d+)$/);
export const chapters = {
  homeOnly: true,
  buildUrl: (id) => "https://tapas.io/rss/series/" + id,
  parse(xml, feedUrl) {
    const id = feedUrl.split("/").at(-1);
    if (!xml.includes("</rss>") || !xml.includes("<link>https://tapas.io/series/" + id + "</link>")) return [];
    const entries = [];
    for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const url = item.match(/<link>([^<]+)<\/link>/)?.[1];
      const label = decodeEntities(item.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
      const date = Date.parse(item.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1]);
      if (!episode(url) || !label || !Number.isFinite(date)) return [];
      entries.push({ key: episode(url), url, label, publishedAt: new Date(date).toISOString() });
    }
    return entries.length === xml.match(/<item\b/g)?.length ? entries.sort(byDate) : [];
  }
};
