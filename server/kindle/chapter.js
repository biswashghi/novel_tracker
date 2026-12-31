import { MAX_BOOKMARK_TEXT } from "../../src/lib/library-fields.js";
import { stripPageAnchor } from "../../src/sites/identity.js";
import { siteForUrl } from "../../src/sites/index.js";

export const MAX_RENDER_BYTES = 1_500_000;
const PAGE_CHARACTERS = 780;

// An adapter can be available to the isolated compatibility scan before
// it is enabled for readers. Enforce the same decision on GET and POST.
export function readerUrl(value) {
  return siteForUrl(value)?.kindleReader?.enabled ? chapterUrl(value) : "";
}

// Only numeric forum post anchors select a chapter within a shared page.
// Never forward query tokens or credentials from a synced bookmark.
export function chapterUrl(value) {
  const site = siteForUrl(value);
  if (!site?.kindleReader) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !site.kindleReader.hosts.includes(url.hostname) || !/^\/[\w./-]+$/.test(url.pathname)) return "";
  url.search = "";
  stripPageAnchor(url);
  return site.identity.chapter(url.href) || site.identity.oneShot?.(url.href) ? url.href : "";
}

export function chapterWork(url, home) {
  const site = siteForUrl(url);
  return site.identity.work(url) || (siteForUrl(home) === site && site.identity.work(home)) || "";
}

export function nextChapter(url, work, link) {
  const next = chapterUrl(link);
  const site = siteForUrl(url);
  if (!work || !next || siteForUrl(next) !== site) return "";
  const id = site.identity.chapter(next);
  if (!id || id === site.identity.chapter(url)) return "";
  // For standalone chapter paths also verify the destination's parsed
  // novel home after loading, before serving it or saving a bookmark.
  const target = site.identity.work(next);
  return !target || target === work ? next : "";
}

// The live scan and the API must agree on what can actually be displayed.
export function prepareChapter(url, data, fallbackLabel) {
  if (!hasProse(data?.paragraphs)) return null;
  const work = chapterWork(url, data.home);
  if (!work && !siteForUrl(url).kindleReader.standalone) return null;
  const label = String(data.label || fallbackLabel || "").trim().slice(0, MAX_BOOKMARK_TEXT);
  if (!label) return null;
  return { work, label, pages: paginate(data.paragraphs) };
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
