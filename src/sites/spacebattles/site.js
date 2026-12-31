import { defineSite, slowIndexPolicy } from "../defaults.js";
import { threadIdentity } from "../threadmarks.js";
import { chapters } from "./chapters.js";

export default defineSite({
  id: "spacebattles",
  kindleReader: true,
  name: "SpaceBattles",
  hosts: ["forums.spacebattles.com"],
  subdomains: false,
  identity: threadIdentity,
  parserHelper: "lib/threadmark-parser.js",
  newChapters: chapters,
  policy: slowIndexPolicy
});
