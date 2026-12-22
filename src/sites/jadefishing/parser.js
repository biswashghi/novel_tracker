globalThis.NovelTrackerSerial({
  id: "jadefishing",
  hostnames: ["jadefishing.com"],
  route: /^\/novel\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i,
  reader: ".entry-content.wp-block-post-content",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])) + "/"
});
