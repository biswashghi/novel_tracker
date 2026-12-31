// XenForo puts several chapters and reader replies on the same page.
globalThis.NovelTrackerThreadmarks = function (id, host) {
  const postHash = /^#post-(\d+)$/;
  function post(root, url) {
    const number = url.hash.match(postHash)?.[1];
    return number && root.querySelector("#js-post-" + number + ".threadmark-category-1");
  }

  // XenForo separates paragraphs with BRs and wraps inline emphasis in tags.
  // Keep the original text order without including quotes or hidden spoilers.
  function readerContent(root, visible) {
    const lines = [];
    function visit(node) {
      if (node.nodeType === 3) {
        lines.push(node.textContent);
        return;
      }
      if (node.nodeType !== 1 || node.matches("nav, blockquote, script, style, template, .bbCodeSpoiler-content") || !visible(node)) return;
      const block = node.matches("p, div, li, h1, h2, h3, h4, h5, h6");
      if (block || node.matches("br")) lines.push("\n");
      for (const child of node.childNodes) visit(child);
      if (block) lines.push("\n");
    }
    visit(root);
    const paragraphs = lines.join("").split(/\n+/).map(line => line.trim()).filter(Boolean);
    const controls = root.closest(".threadmark-category-1").querySelectorAll("a.threadmark-control--next[href]");
    const next = Array.from(controls).find(link => !link.closest(".message-body") && visible(link));
    return { paragraphs, next };
  }

  NovelTrackerParserCore.registerSiteParser({
    id,
    hostnames: [host],
    subdomains: false,
    readerContent,
    reader(root, url) {
      return post(root, url)?.querySelector(".message-body .bbWrapper");
    },
    parse({ core, root, url }) {
      const thread = url.pathname.match(/^\/threads\/((?:[^/]+\.)?\d+)\/(?:(?:1\/)?reader\/)?(?:page-\d+\/?)?$/);
      const item = post(root, url);
      if (!thread || !postHash.test(url.hash)) return null;
      if (!item) return root.querySelector("#js-" + url.hash.slice(1)) ? null : { autoProgressReady: false };
      const label = core.firstText(item, [".threadmark-text", ".threadmarkLabel"]);
      const title = core.firstText(root, ["h1.p-title-value"]);
      if (!title || !label || !item.querySelector(".message-body .bbWrapper")) return { autoProgressReady: false };
      return {
        title,
        novelHomeUrl: url.origin + "/threads/" + thread[1] + "/",
        lastReadChapterLabel: label
      };
    }
  });
};
