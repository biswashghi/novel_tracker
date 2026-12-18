(function () {
  function createParseContext(root, pageUrl) {
    const core = globalThis.NovelTrackerParserCore;
    const docRoot = root && typeof root.querySelector === "function" ? root : document;
    const pageUrlValue = pageUrl || (typeof window !== "undefined" ? window.location.href : "");
    const url = new URL(pageUrlValue);
    const hostname = url.hostname.replace(/^www\./, "");
    const segments = url.pathname.split("/").filter(Boolean);
    const ogTitle = core.cleanTitle(
      core.metaContent(docRoot, "og:title") ||
        core.metaContent(docRoot, "twitter:title", "name")
    );

    return {
      root: docRoot,
      pageUrl: pageUrlValue,
      url,
      hostname,
      segments,
      canonicalHref: docRoot.querySelector('link[rel="canonical"]')?.href || "",
      // Some pages publish a site favicon before the actual book image.
      ogImage: docRoot.querySelector('meta[property="og:image" i]:not([content*="favicon" i])')?.content ||
        core.metaContent(docRoot, "og:image").replace(/^.*favicon.*$/i, ""),
      ogTitle,
      pageTitle: core.cleanTitle(ogTitle || docRoot.title || ""),
      core
    };
  }

  function createFallbackMetadata(context) {
    const { core, root, hostname, pageTitle, canonicalHref, pageUrl } = context;
    const heading = core.firstText(root, ["h1", ".chapter-title", ".entry-title", ".post-title"]);

    return {
      title:
        core.metaContent(root, "og:novel:title", "name") ||
        core.metaContent(root, "twitter:title", "name") ||
        heading ||
        pageTitle ||
        "Untitled Novel",
      sourceSite: hostname,
      novelHomeUrl: canonicalHref || pageUrl,
      lastReadChapterUrl: pageUrl,
      lastReadChapterLabel:
        core.firstText(root, [".chapter-title", ".chr-title", ".reading-detail .title", "h1", "h2"]) ||
        pageTitle,
      coverImageUrl:
        context.ogImage ||
        root.querySelector('img[alt*="cover" i]')?.src ||
        ""
    };
  }

  function parserFor(url) {
    for (const parser of globalThis.NovelTrackerParserCore.getSiteParsers()) {
      const host = parser.hostnames?.find((name) => url.hostname === name ||
        (parser.subdomains !== false && url.hostname.endsWith("." + name)));
      if (host || !parser.hostnames) return { parser, host };
    }
    return {};
  }

  // Kept separate from serializable popup metadata. Resolve again after
  // hydration and SPA navigation, since either can replace the reader.
  function readerRoot(root, url) {
    const { parser } = parserFor(url);
    const reader = parser?.reader;
    const element = typeof reader === "function" ? reader(root, url) : reader && root.querySelector(reader);
    return element || root;
  }

  function extractPageMetadataFromRoot(root, pageUrl) {
    const context = createParseContext(root, pageUrl);
    const fallback = createFallbackMetadata(context);
    const { parser, host } = parserFor(context.url);
    const specific = parser?.parse(context) || null;
    const unavailable = /^(?:just a moment|access denied|sign in|log in|login|verify you are human|chapter unavailable|page not found)\b/i.test(context.root.title || "") ||
      context.root.querySelector("#challenge-form, #cf-challenge-running, [data-cf-challenge]");

    return {
      ...fallback,
      ...specific,
      // Unmatched pages on a known site still support manual saves. A
      // chapter-like word in a series slug must not trigger auto-progress.
      ...(parser && (!specific || unavailable) ? { isChapterPage: false } : {}),
      sourceSite: host || context.hostname,
      lastReadChapterUrl: context.pageUrl
    };
  }

  function extractPageMetadata() {
    return extractPageMetadataFromRoot(document, window.location.href);
  }

  globalThis.NovelTrackerPageMetadata = {
    readerRoot,
    parserFor,
    extractPageMetadata,
    extractPageMetadataFromRoot
  };
})();
