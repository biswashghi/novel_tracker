globalThis.NovelTrackerSerial({
  id: "peachesatdusk",
  hostnames: ["peachesatdusk.com"],
  route: /^\/([a-z0-9-]+)\/((?:chapter|epilogue|prologue|side-story)[-_]\d[\w.-]*)\/?$/i,
  reader: "main .entry-content",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])) + "/",
  title: ({ root }) => root.title?.match(/^.+? - (.+?)(?: \(Novel\))? - Peaches at Dusk$/)?.[1],
  cover: ({ ogImage }) => ogImage
});
