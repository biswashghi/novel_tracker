import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/works\/(\d+)(?:\/|$)/),
  chapter: pathId(/^\/works\/\d+\/episodes\/(\d+)\/?$/)
};

export default defineSite({
  id: "kakuyomu",
  kindleReader: true,
  name: "Kakuyomu",
  hosts: ["kakuyomu.jp"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
