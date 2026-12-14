(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "wanderinginn",
    hostnames: ["wanderinginn.com"],
    subdomains: false,
    reader: ".elementor-widget-theme-post-content",
    parse({ core, root, url }) {
      if (!/^\/20\d\d\/\d\d\/\d\d\/[^/]+\/?$/.test(url.pathname)) return null;
      if (
        !root.querySelector(".eyebrow-chapter-label") ||
        !root.querySelector(".elementor-widget-theme-post-content")
      ) {
        return { autoProgressReady: false };
      }
      return {
        title: "The Wandering Inn",
        novelHomeUrl: url.origin + "/table-of-contents/",
        lastReadChapterLabel: root.title.endsWith(" - The Wandering Inn")
          ? root.title.replace(/ - The Wandering Inn$/, "")
          : core.firstText(root, [".eyebrow-chapter-label"])
      };
    }
  });
})();
