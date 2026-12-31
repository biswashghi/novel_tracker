import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";
import { chapters } from "./chapters.js";

const chapterRoute = /^\/novel\/([a-z0-9-]+)\/(\1-\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/novel\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "jadefishing",
  kindleReader: true,
  name: "Jadefish Translation",
  hosts: ["jadefishing.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/novel\/([a-z0-9-]+)\/?$/i,
    selector: () => "img.attachment-medium"
  },
  newChapters: chapters,
  policy: slowIndexPolicy
});
