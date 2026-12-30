import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/novel\/([a-z0-9-]+)\/chapters\/(ch-\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/novel\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "borntobenovel",
  kindleCompatible: false,
  kindleReader: { paragraphs: "p" },
  name: "BornToBeNovel",
  hosts: ["borntobenovel.com", "www.borntobenovel.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/novel\/([a-z0-9-]+)\/?$/i,
    selector: () => ".novel-cover img"
  },
  policy: { reason: "The index mixes public and premium links." }
});
