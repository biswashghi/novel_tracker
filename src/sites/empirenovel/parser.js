globalThis.NovelTrackerSerial({
  id: "empirenovel",
  hostnames: ["empirenovel.com", "www.empirenovel.com"],
  route: /^\/novel\/([a-z0-9-]+)\/(\d+)\/?$/i,
  reader: "#chapter-content, .chapter-content, #chapterContent, .reading-content, article .prose",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])),
  label: ({ core, root }, match) => core.firstText(root, [".chapter-title", "h1.chapter"]) || "Chapter " + match[2],
  cover: ({ ogImage }) => ogImage
});
