(function () {
  NovelTrackerParserCore.registerRuleSet({
    id: "creativenovels",
    reader: '.entry-content, .chapter-content',
    hostnames: ["creativenovels.com"],
    path: { min: 2, captures: { novelSlug: 0, chapterSlug: 1 } },
    fields: {
      title: [{ titlePart: "novel", useful: true }, { slug: "novelSlug" }],
      novelHomeUrl: [{ link: ".breadcrumb a[href], .breadcrumbs a[href], a[href*='/novel/']" }, { path: "/{novelSlug}/" }],
      lastReadChapterLabel: [
        { text: ["h1", ".entry-title", ".chapter-title"], useful: true },
        { stripSiteSuffix: "Creative Novels", from: "chapterTitle" },
        { slug: "chapterSlug" }
      ],
      coverImageUrl: [{ src: ".novel-cover img" }, { og: "image" }]
    }
  });
})();
