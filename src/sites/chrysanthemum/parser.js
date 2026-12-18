globalThis.NovelTrackerSerial({
  id: "chrysanthemum",
  hostnames: ["chrysanthemumgarden.org"],
  route: /^\/novel-tl\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i,
  reader: ".reader-chapter-text",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])) + "/",
  title: ({ root }) => root.title?.match(/^(.+) — Chapter /)?.[1],
  label: ({ core, root }) => core.firstText(root, [".reader-paper h1", "h1"]),
  cover: ({ ogImage }) => ogImage
});
