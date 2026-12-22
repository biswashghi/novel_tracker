import { PUBLIC_SLUG, chapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://freewebnovel.net/${id}.html`,
  idPattern: PUBLIC_SLUG,
  parse(html, url) {
    // The first page of the archive runs in the opposite direction.
    const latest = html.match(/id="latest-chapter"[^>]*>([\s\S]*?)<\/ul>/i);
    if (!latest) return [];
    return chapterLinks(latest[1], url, /class="con"/, /^\/([a-z0-9-]+)\/(chapter-[\w.-]+)\.html$/i).reverse();
  }
};
