export default [
  {
    site: "Chikari",
    // The reader hydrates client-side and its two routes share no markup, so
    // each seeded chapter names the element that proves it rendered.
    layout: [],
    novels: [
      {
        url: "https://chikari.moe/novels/a-regressors-tale-of-cultivation/2",
        title: "A Regressor’s Tale of Cultivation",
        novelHomeUrl: "https://chikari.moe/novels/a-regressors-tale-of-cultivation",
        lastReadChapterLabel: "Chapter 1: Regressors First Day",
        ready: "main header p"
      },
      {
        url: "https://chikari.moe/series/omniscient-reader/8",
        title: "Omniscient Reader",
        novelHomeUrl: "https://chikari.moe/series/omniscient-reader",
        lastReadChapterLabel: "Chapter 8",
        ready: "img[alt='Page 1']"
      }
    ]
  }
];
