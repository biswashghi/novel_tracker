globalThis.NovelTrackerSerial({
  id: "wtrlab",
  hostnames: ["wtr-lab.com"],
  route: /^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/(chapter-\d[\w.-]*)\/?$/i,
  reader: ".chapter-tracker.active",
  home: ({ url }, match) => url.pathname.slice(0, url.pathname.lastIndexOf("/" + match[2])),
  title: ({ root, core, segments }) => root.title?.match(/^(.+) Chapter [\d.]+ - WTR-LAB$/)?.[1] || core.titleCaseFromSlug(segments[3]),
  cover: ({ ogImage }) => ogImage
});
