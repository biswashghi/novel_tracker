(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "konkon",
    hostnames: ["konkon.ink"],
    subdomains: false,
    reader: ".prose",
    parse({ core, root, url }) {
      if (!/^\/read\/chapter\/\d+\/[^/]+\/?$/.test(url.pathname)) return null;
      const link = root.querySelector('a[href^="/read/"]:not([href^="/read/chapter/"])');
      const slug = link?.href?.match(/\/read\/([a-z0-9_-]+)\/?$/i)?.[1];
      const title = root.title.split(" · ").at(-2) || link?.textContent?.trim();
      if (!slug || !title || !root.querySelector(".prose")) return { autoProgressReady: false };
      return {
        title,
        novelHomeUrl: url.origin + "/read/" + slug,
        lastReadChapterLabel: core.firstText(root, ["h1.sr-only"]) || root.title.split(" · ")[0]
      };
    }
  });
})();
