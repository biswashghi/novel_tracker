globalThis.NovelTrackerSerial({
  id: "fringecapybara",
  hostnames: ["fringecapybara.com", "www.fringecapybara.com"],
  route: /^\/([a-z0-9-]+)\/(ch(?:apter)?-?\d[\w.-]*)\/?$/i,
  reader: "article .sqs-layout",
  home: ({ root, url }, match) => {
    const link = root.querySelector('article a[href$="-toc"]');
    const toc = link && new URL(link.href, url);
    return toc?.origin === url.origin ? toc.pathname : "/" + match[1];
  },
  title: ({ core, root }) => core.firstText(root, ["h1.entry-title"]).split(/\s+[-–—]\s+Ch/i)[0],
  label: ({ core, root }) => core.firstText(root, ["h1.entry-title"]).match(/[-–—]\s+(Ch.+)$/i)?.[1]
});
