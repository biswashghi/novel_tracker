import { PUBLIC_SLUG, latestChapterLinks } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://novelfull.net/${id}.html`,
  idPattern: PUBLIC_SLUG,
  parse: latestChapterLinks
};
