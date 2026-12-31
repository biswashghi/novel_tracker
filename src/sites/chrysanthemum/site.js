import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";
import { chapters } from "./chapters.js";

const chapterRoute = /^\/novel-tl\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/novel-tl\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "chrysanthemum",
  kindleReader: true,
  name: "Chrysanthemum Garden",
  hosts: ["chrysanthemumgarden.org"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/novel-tl\/([a-z0-9-]+)\/?$/i,
    selector: () => "img.book-cover"
  },
  newChapters: chapters,
  policy: slowIndexPolicy
});
