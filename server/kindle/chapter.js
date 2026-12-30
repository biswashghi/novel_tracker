import { siteForUrl } from "../../src/sites/index.js";

export const MAX_RENDER_BYTES = 1_500_000;
const PAGE_CHARACTERS = 780;

// Only the canonical public path goes to the renderer. Never forward
// fragments, query tokens or credentials from a synced bookmark.
export function chapterUrl(value) {
  const site = siteForUrl(value);
  if (!site?.kindleReader || !site.identity.chapter(value)) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !site.hosts.includes(url.hostname) || !/^\/[\w./-]+$/.test(url.pathname)) return "";
  return url.origin + url.pathname;
}

export function chapterWork(url, home) {
  const site = siteForUrl(url);
  return site.identity.work(url) || (siteForUrl(home) === site && site.identity.work(home)) || "";
}

export function nextChapter(url, work, link) {
  const next = chapterUrl(link);
  const site = siteForUrl(url);
  if (!work || siteForUrl(next) !== site || site.identity.chapter(next) === site.identity.chapter(url)) return "";
  // For standalone chapter paths also verify the destination's parsed
  // novel home after loading, before serving it or saving a bookmark.
  const target = site.identity.work(next);
  return !target || target === work ? next : "";
}

export function paginate(paragraphs) {
  const pages = [];
  let remaining = 0;
  for (const text of paragraphs) {
    // Count Unicode code points so a page boundary never splits a surrogate pair.
    const chars = Array.from(text);
    let start = 0;
    while (start < chars.length) {
      if (remaining < Math.min(chars.length - start, PAGE_CHARACTERS)) {
        pages.push([]);
        remaining = PAGE_CHARACTERS;
      }
      let end = Math.min(start + remaining, chars.length);
      if (end < chars.length) {
        for (let i = end; i > end - 100; --i) {
          if (/\s/.test(chars[i])) {
            end = i;
            break;
          }
        }
      }
      pages.at(-1).push(chars.slice(start, end).join("").trim());
      remaining -= end - start + 34;
      start = end;
      while (start < chars.length && /\s/.test(chars[start])) start++;
    }
  }
  return pages;
}

export function hasProse(paragraphs) {
  if (!Array.isArray(paragraphs) || paragraphs.length < 3 || paragraphs.length > 3000) return false;
  let length = 0;
  for (const text of paragraphs) {
    if (typeof text !== "string" || !text.trim()) return false;
    length += text.length;
    if (length > 150000) return false;
  }
  return length >= 400 && !/^(?:please (?:log|sign) in|unlock (?:this )?chapter|this chapter is (?:locked|premium)|subscribe to (?:unlock|read)|verify you are human)\b/i.test(paragraphs[0].trim());
}
