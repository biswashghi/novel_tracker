import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/series\/([a-z0-9-]+)\/((?:chapter|ch|prologue|epilogue|side-story)[-_][\w.-]+)\/?$/i;
const homeWork = pathId(/^\/series\/([a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "vanishintofiction",
  kindleReader: { enabled: false },
  name: "Vanish Into Fiction",
  hosts: ["vanishintofiction.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/series\/([a-z0-9-]+)\/?$/i,
    selector: () => ".summary_image img"
  },
  policy: { reason: "No verified cookieless chapter list." }
});
