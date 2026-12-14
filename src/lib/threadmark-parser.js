// XenForo puts several chapters and reader replies on the same page.
globalThis.NovelTrackerThreadmarks = function (id, host) {
  function post(root, url) {
    const number = url.hash.match(/^#post-(\d+)$/)?.[1];
    return number && root.querySelector("#js-post-" + number + ".threadmark-category-1");
  }
  NovelTrackerParserCore.registerSiteParser({
    id,
    hostnames: [host],
    subdomains: false,
    chapterAnchor: true,
    reader(root, url) {
      return post(root, url)?.querySelector(".message-body .bbWrapper");
    },
    parse({ core, root, url }) {
      const thread = url.pathname.match(/^\/threads\/((?:[^/]+\.)?\d+)\/(?:(?:1\/)?reader\/)?(?:page-\d+\/?)?$/);
      const item = post(root, url);
      if (!thread || !item) return null;
      const label = core.firstText(item, [".threadmark-text", ".threadmarkLabel"]);
      if (!label || !item.querySelector(".message-body .bbWrapper")) return null;
      return {
        title: core.firstText(root, ["h1.p-title-value"]),
        novelHomeUrl: url.origin + "/threads/" + thread[1] + "/",
        lastReadChapterLabel: label
      };
    }
  });
};
