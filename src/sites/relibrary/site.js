import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters, chapterKey } from "./chapters.js";

const identity = {
  work: pathId(/^\/translations\/([^/]+)/),
  chapter: chapterKey
};

export default defineSite({
  id: "relibrary",
  kindleReader: true,
  name: "Re:Library",
  hosts: ["re-library.com"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
