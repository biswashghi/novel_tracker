globalThis.NovelTrackerSerial({
  id: "botitranslation",
  hostnames: ["botitranslation.com", "www.botitranslation.com"],
  route: /^\/chapter\/(\d+)-([\w-]+)\/?$/i,
  reader: ".chapter-content, #chapter-content, .reading-content",
  home: ({ root, url }) => {
    const link = root.querySelector('a[href^="/book/"]');
    const book = link && new URL(link.href, url);
    return book?.origin === url.origin && /^\/book\/\d+-[\w-]+\/?$/.test(book.pathname) ? book.pathname : "";
  },
  title: ({ core, root }) => core.firstText(root, ['a[href^="/book/"]'])
});
