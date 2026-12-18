(function () {
  NovelTrackerParserCore.registerRuleSet({
    id: "royalroad",
    reader: '.chapter-content',
    hostnames: ["royalroad.com"],
    path: { anchor: "fiction", min: 3, captures: { fictionId: 1, fictionSlug: 2, chapterSlug: -1 } },
    fields: {
      title: [{ text: [".fic-title h1", ".font-white"] }, { slug: "fictionSlug" }],
      novelHomeUrl: [{ path: "/fiction/{fictionId}/{fictionSlug}" }],
      lastReadChapterLabel: [{ text: [".chapter-title", ".fic-header h1", "h1"] }, { slug: "chapterSlug" }],
      coverImageUrl: [{ src: ".fiction-cover img" }, { og: "image" }, { src: ".thumbnail img" }]
    }
  });
})();
