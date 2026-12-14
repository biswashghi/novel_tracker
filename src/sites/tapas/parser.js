(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "tapas",
    hostnames: ["tapas.io"],
    subdomains: false,
    reader: "article.js-episode-article.main__body--book",
    parse({ core, root, segments, url }) {
      if (!/^\/episode\/\d+\/?$/.test(url.pathname)) return null;
      const deepLink = core.metaContent(root, "twitter:app:url:iphone", "name");
      const match = deepLink.match(/^tapastic:\/\/series\/(\d+)\/episodes\/(\d+)$/);
      const parts = core.metaContent(root, "og:title").match(/^Read (.+?) :: (.+?) \| Tapas/);
      if (
        !match ||
        match[2] !== segments[1] ||
        !parts ||
        !root.querySelector("#episode-" + segments[1] + " article.main__body--book")
      )
        return null;
      return { title: parts[1], novelHomeUrl: url.origin + "/series/" + match[1], lastReadChapterLabel: parts[2] };
    }
  });
})();
