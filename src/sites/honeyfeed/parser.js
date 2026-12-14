(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "honeyfeed",
    hostnames: ["www.honeyfeed.fm"],
    subdomains: false,
    reader: "article, .chapter-content, .chapter-body, main",
    parse({ core, root, url }) {
      if (!/^\/chapters\/\d+\/?$/.test(url.pathname)) return null;
      // Recommendations also link to novels. Never guess between different books.
      const books = new Map();
      const heading = root.title.replace(/ \| Honeyfeed$/, "");
      for (const link of root.querySelectorAll('a[href^="/novels/"], a[href^="https://www.honeyfeed.fm/novels/"]')) {
        const id = link.href.match(/^https:\/\/www\.honeyfeed\.fm\/novels\/(\d+)\/?$/)?.[1];
        const name = link.textContent?.trim();
        if (id && name && (!root.title.endsWith(" | Honeyfeed") || heading.endsWith(" - " + name))) books.set(id, name);
      }
      if (books.size !== 1) return { autoProgressReady: false };
      const [[id, title]] = books;
      return {
        title,
        novelHomeUrl: url.origin + "/novels/" + id,
        lastReadChapterLabel: core.firstText(root, [".chapter-title", "h1"]) || heading.split(" - ")[0]
      };
    }
  });
})();
