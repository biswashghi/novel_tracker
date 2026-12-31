import { isStorableText } from "../../src/lib/record-text.js";
import { limitText, publicBookmarkUrl } from "../../src/lib/library-fields.js";
import { isChapterUrl, resumePoint, stripPageAnchor } from "../../src/sites/identity.js";
import { siteForUrl } from "../../src/sites/index.js";

export const MAX_RENDER_BYTES = 1_500_000;
const PAGE_CHARACTERS = 780;

// Preserve the editable URL even when neither reading route is available.
// Only the reader gets a stripped, allowlisted chapter URL.
export function destination(value, readerEnabled = false) {
  const url = publicBookmarkUrl(value);
  const site = siteForUrl(url);
  return {
    url,
    browserUrl: site?.kindleCompatible === false ? "" : url,
    readerUrl: readerEnabled && site?.kindleReader?.enabled ? normalizeChapter(url, site) : ""
  };
}

export function kindleBookmark(record, readerEnabled) {
  const { url, label } = resumePoint(record);
  return { label, ...destination(url, readerEnabled) };
}

// The isolated worker can also probe configured adapters pending review.
export function chapterUrl(value) {
  return normalizeChapter(value, siteForUrl(value));
}

export function allowedReaderOrigin(url, hosts) {
  return url.protocol === "https:" && !url.port && !url.username && !url.password && hosts.includes(url.hostname);
}

// Only numeric forum post anchors select a chapter within a shared page.
// Never forward query tokens or credentials from a synced bookmark.
function normalizeChapter(value, site) {
  if (!site?.kindleReader) return "";
  const url = new URL(value);
  if (!allowedReaderOrigin(url, site.kindleReader.hosts) || !/^\/[\w./-]+$/.test(url.pathname)) return "";
  url.search = "";
  stripPageAnchor(url);
  return isChapterUrl(site, url.href) ? url.href : "";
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
export async function loadChapter(url, render, fallbackLabel) {
  const data = await render(url).catch(() => null);
  if (!hasProse(data?.paragraphs)) return null;
  const work = chapterWork(url, data.home);
  const site = siteForUrl(url);
  if (!work && !site.kindleReader.standalone) return null;
  const label = limitText(String(data.label || fallbackLabel || "").trim());
  if (!label || !isStorableText(label)) return null;
  return { work, label, source: site.name, pages: paginate(data.paragraphs), next: nextChapter(url, work, data.next) };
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
