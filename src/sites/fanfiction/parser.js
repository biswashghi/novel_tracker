(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "fanfiction",
    hostnames: ["www.fanfiction.net", "m.fanfiction.net"],
    subdomains: false,
    reader: "#storytext, #storycontent",
    parse({ core, root, segments, url, ogImage }) {
      const match = url.pathname.match(/^\/s\/(\d+)\/(\d+)(?:\/[^/]+)?\/?$/);
      if (!match) return null;
      if (!root.querySelector("#storytext, #storycontent")) return { autoProgressReady: false };
      const label = core.firstText(root, ["#chap_select option:checked", "select[name=chapter] option:checked"]);
      return {
        coverImageUrl: core.coverFrom(root, "#profile_top img.cimage", url) || ogImage || "",
        title: core.firstText(root, ["#profile_top b", "#content b"]) || core.titleCaseFromSlug(segments[3] || ""),
        novelHomeUrl: "https://www.fanfiction.net/s/" + match[1] + "/",
        lastReadChapterLabel: label.replace(/^\d+\.\s*/, "") || "Chapter " + match[2]
      };
    }
  });
})();
