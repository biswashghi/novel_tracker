(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "kakuyomu",
    hostnames: ["kakuyomu.jp"],
    subdomains: false,
    reader: ".widget-episodeBody",
    parse({ core, root, segments, url }) {
      if (!/^\/works\/\d+\/episodes\/\d+\/?$/.test(url.pathname)) return null;
      const title = core.firstText(root, ["#worksEpisodesEpisodeHeader-workInfo h1 a"]);
      const heading = root.querySelector("#worksEpisodesEpisodeHeader-workInfo h2");
      if (!title || !heading || !root.querySelector(".widget-episodeBody")) return { autoProgressReady: false };
      return {
        title,
        novelHomeUrl: url.origin + "/works/" + segments[1],
        lastReadChapterLabel: heading.title || heading.textContent.trim()
      };
    }
  });
})();
