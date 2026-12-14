(function () {
  NovelTrackerParserCore.registerSiteParser({
    id: "patreon",
    reader: '[data-tag="post-content"]',
    hostnames: ["patreon.com"],
    parse({ core, root, url, ogImage, ogTitle }) {
      // A locked preview has a real post URL and title. Keep manual saving
      // available without advancing a reader to a chapter they cannot read.
      const locked = root.querySelector('[data-tag="teaser-post-content"], [data-tag="locked_post_join_button_membership_incentives"]') &&
        !root.querySelector('[data-tag="post-content"]');
      return {
        ...(!locked && /\/posts\/[^/]+\/?$/.test(url.pathname) ? {} : { isChapterPage: false }),
        title:
          core.firstText(root, ["[data-tag='post-title']", "h1"]) ||
          ogTitle ||
          "Patreon Post",
        novelHomeUrl:
          core.metaContent(root, "og:url") ||
          url.toString(),
        lastReadChapterLabel:
          core.firstText(root, ["[data-tag='post-title']", "h1"]) ||
          ogTitle,
        coverImageUrl: core.pickCoverImage(root, ogImage, "img")
      };
    }
  });
})();
