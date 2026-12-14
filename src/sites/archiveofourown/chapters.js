import { decodeEntities } from "../helpers.js";

export function parseChapterIndex(html) {
  const chapters = [];
  const pattern = /<li><a href="(\/works\/\d+\/chapters\/(\d+))">([\s\S]*?)<\/a>\s*<span class="datetime">\((\d{4}-\d{2}-\d{2})\)<\/span>/g;
  for (const [, path, key, label, date] of String(html).matchAll(pattern)) {
    chapters.push({ key, url: `https://archiveofourown.org${path}`, label: decodeEntities(label), publishedAt: `${date}T00:00:00.000Z` });
  }
  return chapters;
}

export const chapters = {
  // The work's chapter index lists every chapter with its date.
  buildUrl: (id) => `https://archiveofourown.org/works/${id}/navigate`,
  parse: parseChapterIndex
};
