globalThis.NovelTrackerSerial({
  id: "freewebnovel",
  hostnames: ["freewebnovel.com"],
  route: /^\/novel\/([a-z0-9-]+)\/(chapter-[\w.-]+)\/?$/i,
  reader: "#article, #chapter-content, .chapter-content",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])),
  title: ({ core, root }) => core.firstText(root, [".booktitle", ".truyen-title"]),
  cover: ({ ogImage }) => ogImage
});
