// Only the matching host's parser is loaded. A URL alone is not evidence
// that the reader has loaded (or that the chapter is unlocked).
globalThis.NovelTrackerSerial = function registerSerial(options) {
  const { id, hostnames, reader, route, home, title, label, cover } = options;
  NovelTrackerParserCore.registerSiteParser({
    id, hostnames, reader, subdomains: false,
    parse(page) {
      const { url, core, root } = page;
      const match = url.pathname.match(route);
      if (!match) return null;
      const node = root.querySelector(reader);
      const text = (node?.innerText ?? node?.textContent ?? "").trim();
      const pending = /^(?:loading(?: chapter)?[. …]*|please wait[. …]*)$/i.test(text);
      const blocked = /^(?:confirm you.re human|verify you are human|please log in|please sign in|unlock (?:this )?chapter|this chapter is (?:locked|premium)|subscribe to (?:unlock|read))/i.test(text) ||
        root.querySelector(".post-password-form, #challenge-form, #cf-error-details, .chapter-locked");
      const path = home(page, match);
      const book = title?.(page, match) || core.titleCaseFromSlug(match[1]);
      const chapter = label?.(page, match) || core.firstText(root, [".chapter-title", "h1.chapter", ".wp-block-post-title", ".header-title"]) ||
        core.titleCaseFromSlug(match[2].replace(/\.html$/, ""));
      const readable = Boolean(!pending && text && path && book && chapter);
      return {
        title: book,
        novelHomeUrl: path ? core.normalizePathUrl(url.href, path) : page.pageUrl,
        lastReadChapterLabel: options.dropTitlePrefix ? core.withoutTitlePrefix(chapter, book) : chapter,
        coverImageUrl: cover?.(page) || "",
        // A pending reader must reach the content script's bounded retry path.
        // Explicitly excluded pages stop that loop immediately.
        isChapterPage: !blocked,
        autoProgressReady: Boolean(blocked || readable)
      };
    }
  });
};
