(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "fanfiction",
    hostnames: ["www.fanfiction.net", "m.fanfiction.net"],
    subdomains: false,
    reader: "#storytext, #storycontent",
    parse({ core, root, segments, url }) {
      const match = url.pathname.match(/^\/s\/(\d+)\/(\d+)(?:\/[^/]+)?\/?$/);
      if (!match || !root.querySelector("#storytext, #storycontent")) return null;
      const label = core.firstText(root, ["#chap_select option:checked", "select[name=chapter] option:checked"]);
      return {
        title: core.firstText(root, ["#profile_top b", "#content b"]) || core.titleCaseFromSlug(segments[3]),
        novelHomeUrl: "https://www.fanfiction.net/s/" + match[1] + "/",
        lastReadChapterLabel: label.replace(/^\d+\.\s*/, "") || "Chapter " + match[2]
      };
    }
  });
})();
