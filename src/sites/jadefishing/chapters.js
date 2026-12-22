import { PUBLIC_SLUG, chapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://jadefishing.com/novel/${id}/`,
  idPattern: PUBLIC_SLUG,
  parse: (html, url) => chapterLinks(html, url, /class="chapter-link"/, /^\/novel\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i)
};
