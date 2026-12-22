globalThis.NovelTrackerSerial({
  id: "borntobenovel",
  hostnames: ["borntobenovel.com", "www.borntobenovel.com"],
  route: /^\/novel\/([a-z0-9-]+)\/chapters\/(ch-\d[\w.-]*)\/?$/i,
  reader: "#chapterContent",
  home: (_, match) => "/novel/" + match[1],
  title: ({ root }) => root.title?.match(/^Chapter .+? - (.+?)(?: \/ | - BornToBeNovel)/i)?.[1],
  cover: ({ ogImage }) => ogImage
});
