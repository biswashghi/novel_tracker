(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "honeyfeed",
    hostnames: ["www.honeyfeed.fm"],
    subdomains: false,
    reader: "article, .chapter-content, .chapter-body, main",
    parse({ core, root, url }) {
      if (!/^\/chapters\/\d+\/?$/.test(url.pathname)) return null;
      const link = [...root.querySelectorAll('a[href^="/novels/"], a[href^="https://www.honeyfeed.fm/novels/"]')].find(
        (a) => /^https:\/\/www\.honeyfeed\.fm\/novels\/\d+\/?$/.test(a.href)
      );
      const id = link?.href?.match(/\/novels\/(\d+)(?:\/|$)/)?.[1];
      const parts = root.title.replace(/ \| Honeyfeed$/, "").split(" - ");
      const title = link?.textContent?.trim() || parts.pop();
      if (!id || !title) return null;
      return {
        title,
        novelHomeUrl: url.origin + "/novels/" + id,
        lastReadChapterLabel: core.firstText(root, [".chapter-title", "h1"]) || parts[0]
      };
    }
  });
})();
