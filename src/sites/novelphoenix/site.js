import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/novel\/([a-z0-9-]+)\/(chapter-[\w.-]+)\/?$/i;
const homeWork = pathId(/^\/novel\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "novelphoenix",
  name: "Novel Phoenix",
  hosts: ["novelphoenix.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/novel\/([a-z0-9-]+)\/?$/i,
    selector: () => ".book-cover img"
  },
  policy: { reason: "No verified cookieless chapter list." }
});
