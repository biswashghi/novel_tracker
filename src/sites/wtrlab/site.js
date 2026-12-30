import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/(chapter-\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/?$/i);

export default defineSite({
  id: "wtrlab",
  kindleCompatible: false,
  kindleReader: { paragraphs: ".chapter-body .wtr-line", post: "/api/reader/get" },
  name: "WTR-LAB",
  hosts: ["wtr-lab.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/?$/i,
    selector: () => ".novel-cover img"
  },
  policy: { reason: "The reader and chapter list load dynamically." }
});
