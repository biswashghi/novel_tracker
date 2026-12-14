(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "relibrary",
    hostnames: ["re-library.com"],
    subdomains: false,
    reader: ".entry-content",
    parse({ core, root, segments, url }) {
      if (
        segments[0] !== "translations" ||
        segments.length < 3 ||
        !/^(chapter|episode|prologue|epilogue|interlude|extra|side-?story|alternate-route)(-|$)/i.test(segments.at(-1))
      )
        return null;
      const title = core.firstText(root, ["#series-title"]) || core.titleCaseFromSlug(segments[1]);
      const heading = core.firstText(root, ["h1.entry-title"]);
      if (!heading || !root.querySelector(".entry-content")) return { autoProgressReady: false };
      return {
        title,
        novelHomeUrl: url.origin + "/translations/" + segments[1] + "/",
        lastReadChapterLabel: heading.startsWith(title + "\n") ? heading.slice(title.length).trim() : heading
      };
    }
  });
})();
