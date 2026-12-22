globalThis.NovelTrackerSerial({
  id: "vanishintofiction",
  hostnames: ["vanishintofiction.com"],
  route: /^\/series\/([a-z0-9-]+)\/((?:chapter|ch|prologue|epilogue|side-story)[-_][\w.-]+)\/?$/i,
  reader: ".reading-content",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])) + "/",
  title: ({ core, root }) => core.firstText(root, [".breadcrumb a[href*='/series/']"]),
  cover: ({ ogImage }) => ogImage
});
