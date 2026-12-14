import { decodeEntities, pathId } from "../helpers.js";

export const chapterKey = pathId(/^(\/20\d\d\/\d\d\/\d\d\/[^/]+)\/?$/);

export const chapters = {
  idPattern: /^inn$/,
  buildUrl: () => "https://wanderinginn.com/table-of-contents/",
  parse(html) {
    if (!html.includes("</html>")) return [];
    const rows = html.match(/class="body-web table-cell"/g);
    const entries = [];
    for (const [, url, label] of html.matchAll(
      /class="body-web table-cell">\s*<a href="(https:\/\/wanderinginn\.com\/[^"]+)">([^<]+)<\/a>/g
    )) {
      const key = chapterKey(url);
      if (!key || !label.trim()) return [];
      entries.push({ key, url, label: decodeEntities(label), publishedAt: "" });
    }
    return entries.length === rows?.length ? entries : [];
  }
};
