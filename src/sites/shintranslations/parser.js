(function () {
  // Current chapter URLs are /chapter/<abbr>-vol-<n>-chapter-<n>-part-<n>/ and
  // their titles only carry the series abbreviation ("TNG Vol. 22 …"). The
  // site menu links every series as /series/<full-slug>-<abbr>[-toc]/ with the
  // text "<Full Title> (<ABBR>)", so the abbreviation resolves the real series.
  function findSeriesLink(root, abbreviation) {
    const pattern = new RegExp(`-${abbreviation}(?:-toc)?/?$`, "i");
    for (const link of root.querySelectorAll?.("a[href*='/series/']") || []) {
      try {
        if (pattern.test(new URL(link.href).pathname)) return link;
      } catch {
        // Ignore malformed hrefs.
      }
    }
    return null;
  }

  // Root-level posts are /<full-series-slug>-vol-<n>-…/; the series page is
  // /series/<full-series-slug>-<abbr>[-toc]/. The longest series slug that
  // starts the post's slug is its series.
  function findSeriesForPost(root, postSlug) {
    let best = null;
    let bestLength = 0;
    for (const link of root.querySelectorAll?.("a[href*='/series/']") || []) {
      try {
        const slug = new URL(link.href).pathname.match(/^\/series\/([^/]+)\/?$/)?.[1] || "";
        const base = slug.replace(/-[a-z0-9]+(?:-toc)?$/i, "");
        if (base && postSlug.startsWith(`${base}-`) && base.length > bestLength) {
          best = link;
          bestLength = base.length;
        }
      } catch {
        // Ignore malformed hrefs.
      }
    }
    return best;
  }

  const seriesName = (link) => link?.textContent?.trim().replace(/\s*\([^)]*\)\s*$/, "") || "";

  NovelTrackerParserCore.registerSiteParser({
    id: "shintranslations",
    reader: '#chapter-content, .post__main, .entry-content, .chapter-content',
    hostnames: ["shintranslations.com"],
    parse({ core, root, hostname, segments, url, ogImage, ogTitle }) {
      const fullTitle = core.stripSiteSuffix(ogTitle || root.title, "Shin Translations");
      const chapterLabel =
        core.usefulText(core.firstText(root, ["h1", ".entry-title", ".post-title"]), hostname) || fullTitle;
      const coverImageUrl = core.pickCoverImage(root, ogImage, ".post-thumbnail img, article img, img[alt*='cover' i]");

      if (segments[0] === "chapter" && segments[1]) {
        const abbreviation = segments[1].match(/^([a-z0-9]+)-(?:vol|chapter|ch)/i)?.[1] || "";
        const seriesLink = abbreviation ? findSeriesLink(root, abbreviation) : null;
        const seriesTitle = seriesName(seriesLink);
        return {
          title: seriesTitle || core.stripChapterSuffix(fullTitle) || fullTitle,
          novelHomeUrl: seriesLink ? core.normalizePathUrl(seriesLink.href, new URL(seriesLink.href).pathname) : url.origin,
          lastReadChapterLabel: chapterLabel,
          coverImageUrl
        };
      }

      // Older posts lived at the site root with the full series name in the title.
      const seriesTitle = core.stripChapterSuffix(fullTitle);
      if (!fullTitle || !/chapter|vol(?:ume)?\./i.test(fullTitle)) {
        return null;
      }

      const seriesLink = segments[0] ? findSeriesForPost(root, segments[0]) : null;
      return {
        title: seriesName(seriesLink) || seriesTitle || fullTitle,
        novelHomeUrl: seriesLink ? core.normalizePathUrl(seriesLink.href, new URL(seriesLink.href).pathname) : url.origin,
        lastReadChapterLabel: chapterLabel,
        coverImageUrl
      };
    }
  });
})();
