import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/(n\d{4}[a-z]{1,2})(?:\/|$)/i),
  chapter: pathId(/^\/n\d{4}[a-z]{1,2}\/(\d+)\/?$/i)
};

export default defineSite({
  id: "syosetu",
  kindleReader: true,
  name: "Syosetu",
  hosts: ["ncode.syosetu.com"],
  subdomains: false,
  identity,
  sourceHost: "api.syosetu.com",
  newChapters: chapters,
  policy: slowIndexPolicy
});
