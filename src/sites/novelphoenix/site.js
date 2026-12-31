import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/novel\/([a-z0-9-]+)\/(chapter-[\w.-]+)\/?$/i;
const homeRoute = /^\/novel\/([a-z0-9-]+)\/?$/i;
const homeWork = pathId(homeRoute);

export default defineSite({
  id: "novelphoenix",
  kindleReader: true,
  name: "Novel Phoenix",
  hosts: ["novelphoenix.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: homeRoute,
    selector: () => ".book-cover img"
  },
  policy: { reason: "No verified cookieless chapter list." }
});
