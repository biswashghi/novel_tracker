import { PUBLIC_SLUG } from "../helpers.js";

// The novel page embeds its newest chapter as JSON; only that one is listed,
// so a reader further back is counted by chapter number.
export function parseNovelPage(html, novelSlug) {
  const text = String(html);
  const start = text.indexOf("\"latestChapter\":{");
  if (start < 0) return [];
  let depth = 0;
  let end = start + "\"latestChapter\":".length;
  for (let index = end, inString = false; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === "\"") inString = false;
    } else if (char === "\"") inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) {
      end = index + 1;
      break;
    }
  }
  let latest;
  try {
    latest = JSON.parse(text.slice(start + "\"latestChapter\":".length, end));
  } catch {
    return [];
  }
  if (!latest?.slug) return [];
  const seconds = Number(latest.publishedAt?.seconds);
  return [{
    key: latest.slug,
    url: `https://www.wuxiaworld.com/novel/${novelSlug}/${latest.slug}`,
    label: String(latest.name || ""),
    publishedAt: Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : ""
  }];
}

export const chapters = {
  buildUrl: (id) => `https://www.wuxiaworld.com/novel/${id}`,
  idPattern: PUBLIC_SLUG,
  parse: (body, feedUrl) => parseNovelPage(body, feedUrl.split("/").pop())
};
