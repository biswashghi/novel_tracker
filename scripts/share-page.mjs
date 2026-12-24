import { readFileSync } from "node:fs";
import { SITES, siteParserFiles } from "../src/sites/index.js";

// The script the share menu runs in Safari's current page: every site's parser,
// then what iOS calls. It works without the extension or its site access.
// With --sites, prints instead the hosts whose links the share menu may open.
if (process.argv.includes("--sites")) {
  process.stdout.write(JSON.stringify(SITES.flatMap((site) => site.hosts.map((host) => ({ host, subdomains: site.subdomains !== false })))));
  process.exit();
}

const files = siteParserFiles().map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
process.stdout.write(`${files.join("\n")}
var ExtensionPreprocessingJS = {
  run(request) {
    let page = {};
    let ready = false;
    try {
      const metadata = globalThis.NovelTrackerPageMetadata;
      page = metadata.extractPageMetadata();
      // A site's holding page, or one still loading, has no chapter text.
      ready = page.autoProgressReady !== false &&
        (!metadata.parserFor(location).parser?.reader || metadata.readerRoot(document, location) !== document);
    } catch {}
    const { title, novelHomeUrl, lastReadChapterLabel, coverImageUrl, isChapterPage } = page;
    request.completionFunction(JSON.parse(JSON.stringify({
      lastReadChapterUrl: location.href, title, novelHomeUrl, lastReadChapterLabel, coverImageUrl, isChapterPage, ready
    })));
  }
};
`);
