import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/series\/([a-z0-9-]+)\/((?:vol-\d+\/)?\d+(?:\.\d+)?)\/?$/i;
const homeWork = pathId(/^\/series\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "fenrirealm",
  // The anonymous chapter area contains a human verification widget.
  kindleReader: { enabled: false },
  name: "Fenrir Realm",
  hosts: ["fenrirealm.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/series\/([a-z0-9-]+)\/?$/i,
    selector: () => ".series-cover img"
  },
  policy: { reason: "The chapter list requires client-side rendering." }
});
