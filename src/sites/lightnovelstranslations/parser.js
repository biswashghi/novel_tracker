(function () {
  NovelTrackerParserCore.registerRuleSet({
    id: "lightnovelstranslations",
    reader: '.text_story',
    hostnames: ["lightnovelstranslations.com"],
    path: { start: ["novel"], min: 3, captures: { novelSlug: 1, chapterSlug: -1 } },
    fields: {
      title: [{ text: [".novel-title", ".book-title", ".post-title"], useful: true }, { slug: "novelSlug" }],
      novelHomeUrl: [{ path: "/novel/{novelSlug}/" }],
      lastReadChapterLabel: [
        { text: [".chapter-title", ".entry-title", "article h1"], useful: true, dropTitlePrefix: true },
        { stripSiteSuffix: "Light Novels Translations", useful: true, dropTitlePrefix: true },
        { slug: "chapterSlug" }
      ],
      coverImageUrl: [{ src: ".book-cover img, .novel-cover img" }, { og: "image" }, { src: "img[alt*='cover' i]" }]
    }
  });
})();
