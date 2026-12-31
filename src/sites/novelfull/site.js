import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";
import { chapters } from "./chapters.js";

const chapterRoute = /^\/([a-z0-9-]+)\/(chapter-[\w.-]+)\.html$/i;
const bookRoute = /^\/([a-z0-9-]+)\.html$/i;
const homeWork = pathId(bookRoute);

export default defineSite({
  id: "novelfull",
  // Cloudflare challenges the production reader. Keep the browser link and scan eligibility.
  kindleReader: { enabled: false },
  name: "NovelFull",
  hosts: ["novelfull.net"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: bookRoute,
    selector: () => ".m-imgtxt .pic img"
  },
  newChapters: chapters,
  policy: slowIndexPolicy
});
