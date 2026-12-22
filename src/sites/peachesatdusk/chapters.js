import { chapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://peachesatdusk.com/${id}/`,
  idPattern: /^(?:apv|rwp)$/,
  parse: (html, url) => chapterLinks(html, url, /target="_self"/, /^\/([a-z0-9-]+)\/((?:chapter|epilogue|prologue|side-story)[-_]\d[\w.-]*)\/?$/i).reverse()
};
