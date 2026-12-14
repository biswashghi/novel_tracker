(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "syosetu",
    hostnames: ["ncode.syosetu.com"],
    subdomains: false,
    reader: ".p-novel__body",
    parse({ core, root, segments, url }) {
      if (!/^\/n\d{4}[a-z]{1,2}\/\d+\/?$/i.test(url.pathname)) return null;
      const home = "/" + segments[0].toLowerCase() + "/";
      const title = core.firstText(root, ['.c-announce a[href="' + home + '"]']);
      if (!title || !root.querySelector(".p-novel__body")) return null;
      return {
        title,
        novelHomeUrl: url.origin + home,
        lastReadChapterLabel: core.firstText(root, ["h1.p-novel__title"])
      };
    }
  });
})();
