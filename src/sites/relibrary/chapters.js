import { decodeEntities, pathId, PUBLIC_SLUG } from "../helpers.js";

export const chapterKey = pathId(
  /^(\/translations\/[^/]+\/(?:[^/]+\/)*(?:chapter|episode|prologue|epilogue|interlude|extra|side-?story|alternate-route)(?:-[^/]+)?)\/?$/i
);

export const chapters = {
  idPattern: PUBLIC_SLUG,
  buildUrl: (id) => "https://re-library.com/translations/" + id + "/",
  parse(html, url) {
    const content = html.match(/class="entry-content">([\s\S]*?)<\/article>/)?.[1];
    if (!content || /class="page-links/.test(content)) return [];
    const entries = new Map();
    for (const [, href, label] of content.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const link = new URL(href, url);
      if (!link.href.startsWith(url)) continue;
      const key = chapterKey(link);
      if (!key) continue;
      const title = decodeEntities(label.replace(/<[^>]*>/g, ""));
      if (!title) return [];
      entries.set(key, { key, url: link.origin + key + "/", label: title, publishedAt: "" });
    }
    return [...entries.values()];
  }
};
