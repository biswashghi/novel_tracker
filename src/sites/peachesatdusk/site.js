import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";
import { chapters } from "./chapters.js";

const chapterRoute = /^\/([a-z0-9-]+)\/((?:chapter|epilogue|prologue|side-story)[-_]\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "peachesatdusk",
  kindleReader: true,
  name: "Peaches at Dusk",
  hosts: ["peachesatdusk.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/(?:apv|rwp)\/?$/i,
    selector: () => ".wp-block-post-featured-image img"
  },
  newChapters: chapters,
  policy: slowIndexPolicy
});
