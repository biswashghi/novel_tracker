(function () {
  NovelTrackerParserCore.registerRuleSet({
    id: "lightnovelstranslations",
    hostnames: ["lightnovelstranslations.com"],
    path: { start: ["novel"], min: 3, captures: { novelSlug: 1, chapterSlug: -1 } },
    fields: {
      title: [{ text: [".novel-title", ".book-title", ".post-title"], useful: true }, { slug: "novelSlug" }],
      novelHomeUrl: [{ path: "/novel/{novelSlug}/" }],
      lastReadChapterLabel: [
        { text: [".chapter-title", ".entry-title", "article h1"], useful: true },
        { stripSiteSuffix: "Light Novels Translations", useful: true },
        { slug: "chapterSlug" }
      ],
      coverImageUrl: [{ og: "image" }, { src: ".book-cover img, .novel-cover img, img[alt*='cover' i]" }]
    }
  });
})();
