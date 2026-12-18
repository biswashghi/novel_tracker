globalThis.NovelTrackerSerial({
  id: "fenrirealm",
  hostnames: ["fenrirealm.com"],
  route: /^\/series\/([a-z0-9-]+)\/((?:vol-\d+\/)?\d+(?:\.\d+)?)\/?$/i,
  reader: ".reader-area",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])),
  title: ({ root }) => root.title?.match(/^(.+) - Chapter .+ - Fenrir Realm$/)?.[1],
  label: ({ core, root }, match) => core.firstText(root, [".chapter-view h2", ".chapter-title"]).split("·")[0].trim() || "Chapter " + match[2].split("/").pop(),
  cover: ({ ogImage }) => ogImage
});
