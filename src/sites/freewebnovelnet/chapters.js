import { PUBLIC_SLUG, latestChapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://freewebnovel.net/${id}.html`,
  idPattern: PUBLIC_SLUG,
  parse: latestChapterLinks
};
