import { decodeEntities, idFrom, pathMatch } from "../helpers.js";

export function parseChapterIndex(html) {
  const chapters = [];
  const pattern = /<li><a href="(\/works\/\d+\/chapters\/(\d+))">([\s\S]*?)<\/a>\s*<span class="datetime">\((\d{4}-\d{2}-\d{2})\)<\/span>/g;
  for (const [, path, key, label, date] of String(html).matchAll(pattern)) {
    chapters.push({ key, url: `https://archiveofourown.org${path}`, label: decodeEntities(label), publishedAt: `${date}T00:00:00.000Z` });
  }
  return chapters;
}

export default {
  id: "archiveofourown",
  name: "Archive of Our Own",
  hosts: ["archiveofourown.org"],
  shortName: "AO3",
  newChapters: {
    // The work's chapter index lists every chapter with its date.
    feedUrl: (novel) => {
      const id = idFrom(novel, /\/works\/(\d+)/);
      return id && `https://archiveofourown.org/works/${id}/navigate`;
    },
    chapterKey: (url) => pathMatch(url, /\/chapters\/(\d+)/)?.[1] || "",
    parse: parseChapterIndex
  }
};
