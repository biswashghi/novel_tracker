globalThis.NovelTrackerSerial({
  id: "freewebnovelnet",
  hostnames: ["freewebnovel.net"],
  route: /^\/([a-z0-9-]+)\/(chapter-[\w.-]+)\.html$/i,
  reader: "#chapter-content",
  home: (_, match) => "/" + match[1] + ".html",
  title: ({ core, root }) => core.firstText(root, ["h2.tit", ".truyen-title"]),
  cover: ({ ogImage }) => ogImage
});
