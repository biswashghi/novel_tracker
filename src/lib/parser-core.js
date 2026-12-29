(function () {
  const parsers = new Map();

  function cleanTitle(title) {
    return String(title || "")
      .replace(/\s+/g, " ")
      .replace(/\s+[-|:]\s+[^-|:]+$/, "")
      .trim();
  }

  function firstText(root, selectors) {
    for (const selector of selectors) {
      const node = root.querySelector(selector);
      const value = node?.textContent?.trim();
      if (value) {
        return value;
      }
    }

    return "";
  }

  function metaContent(root, name, attr = "property") {
    return root.querySelector(`meta[${attr}="${name}"]`)?.content?.trim() || "";
  }

  function normalizePathUrl(url, pathname) {
    try {
      const parsed = new URL(url);
      parsed.pathname = pathname;
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    } catch {
      return url;
    }
  }

  function titleCaseFromSlug(slug) {
    return String(slug || "")
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  function usefulText(value, hostname) {
    const text = String(value || "").trim();
    const comparableText = text.toLowerCase().replace(/^www\./, "");
    if (!text || comparableText === hostname || /just a moment/i.test(text) || /bar menu/i.test(text)) {
      return "";
    }

    return text;
  }

  function splitNovelAndChapterTitle(title) {
    const value = String(title || "").replace(/\s+/g, " ").trim();
    const pipeParts = value.split(/\s+\|\s+/);
    if (pipeParts.length >= 2) {
      return {
        novelTitle: cleanTitle(pipeParts[0]),
        chapterLabel: cleanTitle(pipeParts.slice(1).join(" | "))
      };
    }

    return {
      novelTitle: "",
      chapterLabel: cleanTitle(value)
    };
  }

  function stripSiteSuffix(title, siteName) {
    return cleanTitle(String(title || "").replace(new RegExp(`\\s+[–-]\\s+${siteName}$`, "i"), ""));
  }

  function stripChapterSuffix(title) {
    return cleanTitle(
      String(title || "")
        .replace(/\s+(?:vol(?:ume)?\.?\s*\d+\s*)?chapter\s+\d+.*$/i, "")
        .replace(/\s+ch(?:apter)?\.?\s*\d+.*$/i, "")
    );
  }

  function coverSource(image, baseUrl) {
    if (!image) return "";
    // Lazy-loaded covers can still have a data URI placeholder in src.
    for (const value of [image.dataset?.src, image.dataset?.lazySrc, image.currentSrc, image.src]) {
      if (!value) continue;
      try {
        const url = new URL(value, image.baseURI || baseUrl);
        if (url.protocol === "https:" || url.protocol === "http:") return url.href;
      } catch {
        // Try the next attribute.
      }
    }
    return "";
  }

  function coverFrom(root, selector, baseUrl) {
    return coverSource(root.querySelector(selector), baseUrl);
  }

  function pickCoverImage(root, ogImage, selector) {
    return ogImage || coverFrom(root, selector);
  }

  function registerSiteParser(parser) {
    if (!parser?.id || typeof parser.parse !== "function") {
      throw new Error("Site parser must include an id and parse function");
    }

    parsers.set(parser.id, parser);
  }

  /* Declarative rule sets: data interpreted here, never code. A site whose
     pages need only selectors and URL segments is described as a rule set,
     so a layout fix can one day ship as data instead of a store release. */

  const RULE_FIELDS = ["title", "novelHomeUrl", "lastReadChapterLabel", "coverImageUrl"];
  const MAX_SELECTOR_LENGTH = 300;
  const isText = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_SELECTOR_LENGTH;

  function querySafe(root, selector, read) {
    try {
      return read(root.querySelector(selector)) || "";
    } catch {
      return "";
    }
  }

  // Each source kind reads one thing; unknown kinds read nothing, so a rule set
  // written for a newer engine degrades instead of throwing.
  const SOURCES = {
    text: (source, page) => (Array.isArray(source.text) && source.text.every(isText) ? firstTextSafe(page.root, source.text) : ""),
    slug: (source, page) => titleCaseFromSlug(String(page.captures[source.slug] || "").replace(source.dropSuffix ? new RegExp(`${escapeForRegExp(source.dropSuffix)}$`) : /$^/, "")),
    path: (source, page) => {
      let missing = false;
      const pathname = String(source.path).replace(/\{(\w+)\}/g, (_, name) => {
        missing ||= !page.captures[name];
        return page.captures[name] || "";
      });
      return missing || !pathname.startsWith("/") ? "" : normalizePathUrl(page.url.toString(), pathname);
    },
    og: (source, page) => (source.og === "image" ? page.ogImage : source.og === "title" ? page.ogTitle : ""),
    src: (source, page) => (isText(source.src) ? querySafe(page.root, source.src, (node) => coverSource(node, page.url)) : ""),
    link: (source, page) => (isText(source.link) ? querySafe(page.root, source.link, (node) => node?.href) : ""),
    titlePart: (source, page) => {
      const parts = splitNovelAndChapterTitle(page.root.title || page.ogTitle);
      return source.titlePart === "novel" ? parts.novelTitle : source.titlePart === "chapter" ? parts.chapterLabel : "";
    },
    stripSiteSuffix: (source, page) => {
      if (!isText(source.stripSiteSuffix)) return "";
      const title = page.root.title || page.ogTitle;
      const from = source.from === "chapterTitle" ? splitNovelAndChapterTitle(title).chapterLabel || page.ogTitle : title;
      return stripSiteSuffix(from, escapeForRegExp(source.stripSiteSuffix));
    }
  };

  function escapeForRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function firstTextSafe(root, selectors) {
    try {
      return firstText(root, selectors);
    } catch {
      return "";
    }
  }

  // "Ambition of Oda Nobuna — Volume 5 Chapter 6" reads as just the chapter
  // once the novel's title is known; a label that is only the title stays.
  function withoutTitlePrefix(value, title) {
    if (!value || !title || !value.toLowerCase().startsWith(title.toLowerCase())) return value;
    const rest = value.slice(title.length).replace(/^\s*[—–\-:|]\s*/, "");
    return rest && rest !== value.slice(title.length) ? rest : value;
  }

  function readSource(source, page) {
    const kind = Object.keys(SOURCES).find((name) => Object.prototype.hasOwnProperty.call(source || {}, name));
    const value = kind ? SOURCES[kind](source, page) : "";
    return source?.useful ? usefulText(value, page.hostname) : String(value || "").trim();
  }

  // The path rule: an `anchor` segment to find (or a `start` prefix the path
  // must begin with), at least `min` segments from there, and named captures
  // counted from the anchor, or from the end when negative.
  function matchPath(rule, segments) {
    let base = 0;
    if (rule.anchor != null) {
      base = segments.indexOf(rule.anchor);
      if (base < 0) return null;
    } else if (Array.isArray(rule.start)) {
      if (rule.start.some((segment, index) => segments[index] !== segment)) return null;
    }
    if (segments.length < base + Number(rule.min || 0)) return null;
    const captures = {};
    for (const [name, offset] of Object.entries(rule.captures || {})) {
      captures[name] = Number(offset) < 0 ? segments[segments.length + Number(offset)] : segments[base + Number(offset)];
    }
    return captures;
  }

  function registerRuleSet(rules) {
    if (!rules?.id || !Array.isArray(rules.hostnames) || !rules.hostnames.every(isText) || typeof rules.fields !== "object") {
      throw new Error("Rule set must include an id, hostnames and fields");
    }
    registerSiteParser({
      id: rules.id,
      hostnames: rules.hostnames,
      reader: rules.reader,
      parse({ root, hostname, segments, url, ogImage, ogTitle }) {
        const captures = matchPath(rules.path || {}, segments);
        if (!captures) return null;
        const page = { root, hostname, url, ogImage, ogTitle, captures };
        const result = {};
        for (const field of RULE_FIELDS) {
          const sources = Array.isArray(rules.fields[field]) ? rules.fields[field] : [];
          result[field] = "";
          for (const source of sources) {
            const value = source?.dropTitlePrefix ? withoutTitlePrefix(readSource(source, page), result.title) : readSource(source, page);
            if (value) {
              result[field] = value;
              break;
            }
          }
        }
        if (result.novelHomeUrl && result.novelHomeUrl.replace(/\/$/, "") === normalizePathUrl(url, url.pathname).replace(/\/$/, "")) {
          result.isChapterPage = false;
        }
        return result;
      }
    });
  }

  function getSiteParsers() {
    return [...parsers.values()];
  }

  globalThis.NovelTrackerParserCore = {
    cleanTitle,
    firstText,
    getSiteParsers,
    metaContent,
    normalizePathUrl,
    coverFrom,
    pickCoverImage,
    registerRuleSet,
    registerSiteParser,
    splitNovelAndChapterTitle,
    stripChapterSuffix,
    stripSiteSuffix,
    titleCaseFromSlug,
    usefulText,
    withoutTitlePrefix
  };
})();
