(function () {
  const episodePath = /^\/episode\/(\d+)\/?$/;
  function reader(root, url) {
    const episode = url.pathname.match(episodePath)?.[1];
    return episode && root.querySelector("#episode-" + episode + " article.main__body--book");
  }

  NovelTrackerParserCore.registerSiteParser({
    id: "tapas",
    hostnames: ["tapas.io"],
    subdomains: false,
    reader,
    parse({ core, root, segments, url }) {
      if (!episodePath.test(url.pathname)) return null;
      const deepLink = core.metaContent(root, "twitter:app:url:iphone", "name");
      const match = deepLink.match(/^tapastic:\/\/series\/(\d+)\/episodes\/(\d+)$/);
      const parts = core.metaContent(root, "og:title").match(/^Read (.+?) :: (.+?) \| Tapas/);
      if (!match || match[2] !== segments[1] || !parts || !reader(root, url)) return { autoProgressReady: false };
      return { title: parts[1], novelHomeUrl: url.origin + "/series/" + match[1], lastReadChapterLabel: parts[2] };
    }
  });
})();
