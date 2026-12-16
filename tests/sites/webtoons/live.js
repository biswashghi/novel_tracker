export default [
  {
    site: "WEBTOON",
    layout: ["#_imageList", "h1.subj_episode"],
    novels: [
      {
        url: "https://www.webtoons.com/en/fantasy/tower-of-god/season-1-ep-0/viewer?title_no=95&episode_no=1",
        novelHomeUrl: "https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95",
        ready: "#_imageList",
        title: "Tower of God",
        lastReadChapterLabel: "[Season 1] Ep. 0"
      },
      {
        url: "https://www.webtoons.com/en/canvas/the-ink-apprentice/chapter-1-the-wizards-house/viewer?title_no=613601&episode_no=1",
        novelHomeUrl: "https://www.webtoons.com/en/canvas/the-ink-apprentice/list?title_no=613601",
        ready: "#_imageList",
        title: "The Ink Apprentice",
        lastReadChapterLabel: "Chapter 1 - The Wizard's House"
      }
    ]
  },
  {
    // An iPhone is redirected to m.webtoons.com, a different viewer with no
    // series heading.
    site: "WEBTOON (phone)",
    use: {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      viewport: { width: 390, height: 844 }
    },
    layout: ["#_viewer", "h1.h1_viewer"],
    novels: [
      {
        url: "https://m.webtoons.com/en/fantasy/tower-of-god/season-1-ep-0/viewer?title_no=95&episode_no=1",
        novelHomeUrl: "https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95",
        ready: "#_viewer",
        title: "Tower of God",
        lastReadChapterLabel: "[Season 1] Ep. 0"
      }
    ]
  }
];
