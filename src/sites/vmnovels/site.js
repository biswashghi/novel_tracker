import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/((?!status-update-|announcement-|update-)[a-z][a-z0-9-]*)-(\d+(?:-\d+)?)\/?$/i;
const homeWork = pathId(/^\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "vmnovels",
  kindleReader: true,
  name: "Vanilla Muse Novels",
  hosts: ["vmnovels.com", "www.vmnovels.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  policy: { reason: "Chapter indexes can lead to external hosts." }
});
