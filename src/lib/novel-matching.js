import { sameSiteWork, classifyPage, isWorkNavigation, stripPageAnchor } from "../sites/identity.js";
import { belongToDifferentNovels, comparableNovelHome, matchesNovelIdentity } from "./sync-core.js";

// Which saved novel a page belongs to. The library's save paths and the popup
// preview both ask here, so they can never disagree.
function normalizeText(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function getUrlParts(url) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname
      .split("/")
      .map((segment) => segment.trim().toLowerCase())
      .filter(Boolean);

    return {
      hostname: parsed.hostname.replace(/^www\./, ""),
      segments
    };
  } catch {
    return {
      hostname: "",
      segments: []
    };
  }
}

function looksNumeric(value) {
  return /^[0-9]+$/.test(value);
}

function looksChapterSlug(value) {
  return /(^|[-_])(chapter|chap|ch|episode|ep|prologue|epilogue|volume|vol|book|part)([-_]*\d+|[-_]|$)/i.test(value);
}

function segmentShape(segment) {
  if (!segment) {
    return "empty";
  }

  if (looksChapterSlug(segment)) {
    return "chapter";
  }

  if (looksNumeric(segment)) {
    return "number";
  }

  if (/^[a-z-]+$/.test(segment)) {
    return "slug";
  }

  if (/^[a-z0-9-]+$/.test(segment)) {
    return "mixed";
  }

  return "other";
}

function pathStartsWith(path, prefix) {
  if (!prefix.length || path.length < prefix.length) {
    return false;
  }

  return prefix.every((segment, index) => path[index] === segment);
}

function countSharedPrefix(left, right) {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function isNumericChildOfHome(url, novelHomeUrl) {
  const chapter = getUrlParts(url);
  const home = getUrlParts(novelHomeUrl);
  const chapterId = chapter.segments[chapter.segments.length - 1] || "";

  return (
    Boolean(chapter.hostname) &&
    chapter.hostname === home.hostname &&
    chapter.segments.length === home.segments.length + 1 &&
    pathStartsWith(chapter.segments, home.segments) &&
    /^\d+(?:\.\d+)?$/.test(chapterId)
  );
}

function hasChapterSignal(url, label, novelHomeUrl = "") {
  const normalizedLabel = normalizeText(label);
  const { segments } = getUrlParts(url);

  return (
    /(^|[^a-z])(chapter|chap|ch|episode|ep|prologue|epilogue|volume|vol|book|part)([^a-z]|$)/i.test(normalizedLabel) ||
    segments.some((segment) => looksChapterSlug(segment)) ||
    segments.some((segment) => /\d/.test(segment) && segment.includes("-")) ||
    isNumericChildOfHome(url, novelHomeUrl)
  );
}

export function isLikelyChapterPage(input) {
  const kind = classifyPage(input);
  return kind === "chapter" || (kind === "unsupported" &&
    hasChapterSignal(input?.lastReadChapterUrl, input?.lastReadChapterLabel, input?.novelHomeUrl));
}

function hasSameNovelHome(savedNovel, incoming) {
  const savedHome = comparableNovelHome(savedNovel);
  return Boolean(savedHome && savedHome === comparableNovelHome(incoming));
}

export function matchesSavedChapterPattern(savedNovel, incoming) {
  const savedChapter = getUrlParts(savedNovel.lastReadChapterUrl);
  const incomingChapter = getUrlParts(incoming.lastReadChapterUrl);
  const novelHome = getUrlParts(savedNovel.novelHomeUrl);

  if (!isLikelyChapterPage(incoming)) return false;
  const sameWork = sameSiteWork(savedNovel, incoming);
  if (sameWork === false) return false;
  // A bookmark saved from the work's own page must still follow the first
  // chapter read, or Continue keeps opening the novel page.
  if (sameWork && classifyPage(incoming) === "chapter" && (classifyPage(savedNovel) === "chapter" ||
      isWorkNavigation(savedNovel.lastReadChapterUrl, savedNovel.novelHomeUrl))) {
    return true;
  }
  if (!savedChapter.hostname || savedChapter.hostname !== incomingChapter.hostname) {
    return false;
  }

  if (!hasChapterSignal(savedNovel.lastReadChapterUrl, savedNovel.lastReadChapterLabel, savedNovel.novelHomeUrl)) {
    return false;
  }

  if (!hasChapterSignal(
    incoming.lastReadChapterUrl,
    incoming.lastReadChapterLabel,
    incoming.novelHomeUrl || savedNovel.novelHomeUrl
  )) {
    return false;
  }

  // Both chapters name the same novel page, so their URLs need not share a
  // shape (Wattpad parts are /<partId>-<slug> with nothing in common).
  if (hasSameNovelHome(savedNovel, incoming)) {
    return true;
  }

  const sharedPrefix = countSharedPrefix(savedChapter.segments, incomingChapter.segments);
  const requiredPrefix = Math.min(
    Math.max(savedChapter.segments.length - 1, 1),
    Math.max(incomingChapter.segments.length - 1, 1)
  );

  const followsNovelRoot =
    novelHome.segments.length > 0 &&
    pathStartsWith(savedChapter.segments, novelHome.segments.slice(0, Math.min(2, novelHome.segments.length))) &&
    pathStartsWith(incomingChapter.segments, novelHome.segments.slice(0, Math.min(2, novelHome.segments.length)));

  const shapeMatches =
    savedChapter.segments.length === incomingChapter.segments.length &&
    savedChapter.segments.every((segment, index) => {
      const savedShape = segmentShape(segment);
      const incomingShape = segmentShape(incomingChapter.segments[index]);
      return savedShape === incomingShape || (savedShape === "chapter" && incomingShape === "mixed");
    });

  return (
    sharedPrefix >= requiredPrefix ||
    (followsNovelRoot && sharedPrefix >= Math.min(2, savedChapter.segments.length, incomingChapter.segments.length)) ||
    (shapeMatches && sharedPrefix >= Math.max(1, requiredPrefix - 1))
  );
}

/**
 * The canonical "is this page already tracked?" answer: exact identity match,
 * then a chapter-pattern match gated on the page looking like a chapter.
 *
 * Exported because the popup preview has to ask the identity question exactly
 * the way saving answers it — a looser preview matcher used to announce "New
 * novel detected" right before the save merged into an existing entry.
 */
export function findExistingNovelForSave(novels, incoming) {
  const directMatch = novels.find((novel) => matchesNovelIdentity(novel, incoming));
  if (directMatch) {
    return directMatch;
  }

  if (!isLikelyChapterPage(incoming)) {
    return undefined;
  }

  return novels.find((novel) => {
    return (
      normalizeText(novel.sourceSite) === normalizeText(incoming.sourceSite) &&
      !belongToDifferentNovels(novel, incoming) &&
      matchesSavedChapterPattern(novel, incoming)
    );
  });
}

/**
 * The record a save of `source` (page metadata or the popup's form) would
 * produce, so a preview lookup and the save itself use exactly the same
 * values. `status` is left undefined when the caller has none, so saving an
 * already tracked novel keeps its status.
 */
export function buildSaveCandidate(source) {
  const chapterUrl = String(source.lastReadChapterUrl || "").trim();

  return {
    title: String(source.title || "").trim(),
    sourceSite: getHostname(chapterUrl),
    novelHomeUrl: String(source.novelHomeUrl || "").trim() || chapterUrl,
    lastReadChapterUrl: chapterUrl,
    lastReadChapterLabel: String(source.lastReadChapterLabel || "").trim(),
    coverImageUrl: String(source.coverImageUrl || "").trim(),
    status: source.status || undefined
  };
}

export function normalizeUrl(url) {
  if (!url) {
    return "";
  }

  try {
    const parsed = new URL(url);
    if (!new Set(["http:", "https:"]).has(parsed.protocol)) {
      return "";
    }
    stripPageAnchor(parsed);
    return parsed.toString();
  } catch {
    return String(url).trim();
  }
}

export function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export { matchesNovelIdentity as matchesNovel };
