(function () {
  NovelTrackerParserCore.registerRuleSet({
    id: "novelbin",
    reader: '#chr-content, .chr-content',
    hostnames: ["novelbin.com"],
    path: { anchor: "b", min: 2, captures: { novelSlug: 1 } },
    fields: {
      title: [{ text: [".info h3", ".book h3", ".truyen-title", "h1"] }, { slug: "novelSlug" }],
      novelHomeUrl: [{ path: "/b/{novelSlug}" }],
      lastReadChapterLabel: [{ text: [".chr-title", ".chapter-title", "h1", "h2"] }, { og: "title" }],
      coverImageUrl: [{ src: ".book img" }, { og: "image" }, { src: ".info img" }]
    }
  });
})();
