import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";
import { chapters } from "./chapters.js";

const chapterRoute = /^\/([a-z0-9-]+)\/(chapter-[\w.-]+)\.html$/i;
const homeWork = pathId(/^\/([a-z0-9-]+)\.html$/i);

export default defineSite({
  id: "freewebnovelnet",
  kindleReader: true,
  name: "FreeWebNovel.net",
  hosts: ["freewebnovel.net"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/([a-z0-9-]+)\.html$/i,
    selector: () => ".book img"
  },
  newChapters: chapters,
  policy: slowIndexPolicy
});
