globalThis.NovelTrackerSerial({
  id: "novelfull",
  hostnames: ["novelfull.net"],
  route: /^\/([a-z0-9-]+)\/(chapter-[\w.-]+)\.html$/i,
  reader: "#chapter-content",
  home: (_, match) => "/" + match[1] + ".html",
  title: ({ core, root }) => core.firstText(root, [".truyen-title"]),
  dropTitlePrefix: true,
  cover: ({ ogImage }) => ogImage
});
