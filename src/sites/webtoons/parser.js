(function () {
  // Desktop and phone (m.webtoons.com) viewers differ; the phone page has no
  // series heading, so the title comes from "Series - Episode" in og:title.
  const VIEWER = /^\/([a-z-]+)\/([a-z0-9-]+)\/([^/]+)\/[^/]+\/viewer\/?$/i;
  const reader = (root) => root.querySelector("#_imageList") || root.querySelector("#_viewer");

  NovelTrackerParserCore.registerSiteParser({
    id: "webtoons",
    hostnames: ["webtoons.com"],
    reader,
    parse({ core, root, url }) {
      const path = url.pathname.match(VIEWER);
      const titleNo = url.searchParams.get("title_no");
      if (!path || !/^\d+$/.test(titleNo || "") || !/^\d+$/.test(url.searchParams.get("episode_no") || "")) return null;
      const label = core.firstText(root, ["h1.subj_episode", "h1.h1_viewer"]);
      const heading = core.metaContent(root, "og:title");
      const suffix = " - " + label;
      if (!label || !heading.endsWith(suffix) || !reader(root)) return { autoProgressReady: false };
      return {
        title: core.firstText(root, [".subj_info a.subj"]) || heading.slice(0, -suffix.length),
        novelHomeUrl: `https://www.webtoons.com/${path[1]}/${path[2]}/${path[3]}/list?title_no=${titleNo}`,
        lastReadChapterLabel: label,
        coverImageUrl: core.metaContent(root, "og:image")
      };
    }
  });
})();
