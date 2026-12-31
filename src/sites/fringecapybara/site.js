import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/([a-z0-9-]+)\/(ch(?:apter)?-?\d[\w.-]*)\/?$/i;
// Contents pages use unrelated abbreviations. Match those by the chapter URL.
const homeWork = pathId(/^\/((?![a-z0-9-]+-toc\/?$)[a-z0-9-]+)\/?$/i);

export default defineSite({
  id: "fringecapybara",
  kindleReader: true,
  name: "Fringe Capybara",
  hosts: ["fringecapybara.com", "www.fringecapybara.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  policy: { reason: "Contents links use independent slugs and can repeat chapter URLs." }
});
