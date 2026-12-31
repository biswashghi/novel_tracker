import { defineSite, slowIndexPolicy } from "../defaults.js";
import { threadIdentity } from "../threadmarks.js";
import { chapters } from "./chapters.js";

export default defineSite({
  id: "sufficientvelocity",
  kindleReader: true,
  name: "Sufficient Velocity",
  hosts: ["forums.sufficientvelocity.com"],
  subdomains: false,
  identity: threadIdentity,
  parserHelper: "lib/threadmark-parser.js",
  newChapters: chapters,
  policy: slowIndexPolicy
});
