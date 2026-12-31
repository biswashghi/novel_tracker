import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

export default defineSite({
  id: "botitranslation",
  kindleReader: { enabled: false },
  name: "Boti Translation",
  hosts: ["botitranslation.com", "www.botitranslation.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: pathId(/^\/book\/(\d+)-[\w-]+\/?$/i),
    chapter: pathId(/^\/chapter\/(\d+)-([\w-]+)\/?$/i)
  },
  policy: { reason: "No verified cookieless chapter list." }
});
