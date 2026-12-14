import { siteForUrl } from "../sites/index.js";

// Derived on read, never stored or synced, so a better rule applies to past
// chapters too. The label is trusted over the URL, and a URL number counts
// only after a "chapter" word: bare path numbers are site ids (Royal Road
// /chapter/301778/, AO3 /chapters/22409387, Chikari /2 for "Chapter 1").

const NUMBER = "(\\d{1,6})";
// "12.5" is read as chapter 12, part 5.
const CHAPTER_IN_LABEL = new RegExp(`\\b(?:chapter|chap|ch|episode|ep)\\.?\\s*${NUMBER}(?:\\.(\\d{1,3})(?!\\d))?`, "i");
const VOLUME_IN_LABEL = new RegExp(`\\b(?:volume|vol|book)\\.?\\s*${NUMBER}`, "i");
const PART_IN_LABEL = new RegExp(`\\bpart\\s*${NUMBER}`, "i");
// Royal Road titles chapters "1. Good Morning Brother".
const LEADING_NUMBER = new RegExp(`^${NUMBER}(?:\\.(\\d{1,3}))?(?=\\s*[.:\\-–—)]\\s|\\s*$)`);
const CJK_CHAPTER = new RegExp(`第\\s*${NUMBER}\\s*[章話话回節节]`);
const PROLOGUE = /^\s*(?:prologue|prolog)\b/i;

// A dash after the number starts the title, not a part: "chapter-1-1-beta-test" is chapter 1.
const CHAPTER_IN_SLUG = new RegExp(`(?:^|[-_])(?:chapter|chap|ch)[-_]?${NUMBER}(?:\\.(\\d{1,3}))?(?=[-_.]|$)`, "i");
const VOLUME_IN_SLUG = new RegExp(`(?:^|[-_])(?:volume|vol|book)[-_]?${NUMBER}(?=[-_]|$)`, "i");
const PART_IN_SLUG = new RegExp(`(?:^|[-_])part[-_]?${NUMBER}(?=[-_]|$)`, "i");

function build(chapter, { volume, part } = {}) {
  const ordinal = { chapter: Number(chapter) };
  if (volume != null) ordinal.volume = Number(volume);
  if (part != null) ordinal.part = Number(part);
  return ordinal;
}

function fromLabel(label) {
  const text = String(label || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const volume = text.match(VOLUME_IN_LABEL)?.[1];
  const chapter = text.match(CHAPTER_IN_LABEL);
  if (chapter) return build(chapter[1], { volume, part: text.match(PART_IN_LABEL)?.[1] ?? chapter[2] });
  const cjk = text.match(CJK_CHAPTER);
  if (cjk) return build(cjk[1], { volume });
  const leading = text.match(LEADING_NUMBER);
  if (leading) return build(leading[1], { volume, part: leading[2] });
  if (PROLOGUE.test(text)) return build(0, { volume });
  return null;
}

function lastSegment(url) {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    return decodeURIComponent(segments.at(-1) || "").replace(/\.html?$/i, "");
  } catch {
    return "";
  }
}

function fromUrl(url) {
  const slug = lastSegment(url);
  const chapter = slug.match(CHAPTER_IN_SLUG);
  if (!chapter) return null;
  return build(chapter[1], {
    volume: slug.match(VOLUME_IN_SLUG)?.[1],
    part: slug.match(PART_IN_SLUG)?.[1] ?? chapter[2]
  });
}

function defaultOrdinal(label, url) {
  return fromLabel(label) || fromUrl(url);
}

export function parseChapterOrdinal(label, url) {
  const ordinal = siteForUrl(url)?.identity.ordinal;
  return ordinal ? ordinal(label, url, defaultOrdinal) : defaultOrdinal(label, url);
}
