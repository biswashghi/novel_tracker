import { PUBLIC_SLUG, chapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://chrysanthemumgarden.org/novel-tl/${id}/`,
  idPattern: PUBLIC_SLUG,
  parse: (html, url) => chapterLinks(html, url, /class="has-text"/, /^\/novel-tl\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i)
};
