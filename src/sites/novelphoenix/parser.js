globalThis.NovelTrackerSerial({
  id: "novelphoenix",
  hostnames: ["novelphoenix.com"],
  route: /^\/novel\/([a-z0-9-]+)\/(chapter-[\w.-]+)\/?$/i,
  reader: "#chapter-container #content",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])),
  title: ({ root }) => root.title?.match(/^Chapter .+? - (.+) - Novel Phoenix$/)?.[1],
  cover: ({ ogImage }) => ogImage
});
