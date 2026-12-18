globalThis.NovelTrackerSerial({
  id: "vmnovels",
  hostnames: ["vmnovels.com", "www.vmnovels.com"],
  route: /^\/((?!status-update-|announcement-|update-)[a-z][a-z0-9-]*)-(\d+(?:-\d+)?)\/?$/i,
  reader: "article.type-post .entry-content",
  home: (_, match) => "/" + match[1] + "/",
  title: ({ core, root }) => core.firstText(root, ["h1.entry-title"]).replace(/\s+\d+(?:[.-]\d+)?$/, ""),
  label: (_, match) => "Chapter " + match[2]
});
