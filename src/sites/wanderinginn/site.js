import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters, chapterKey } from "./chapters.js";

// Only the parser can distinguish chapters from dated news posts.
const bookPage = pathId(/^\/(table-of-contents)\/?$/);
const identity = {
  work: (url) => (bookPage(url) ? "inn" : ""),
  chapter: chapterKey
};

export default defineSite({
  id: "wanderinginn",
  kindleReader: true,
  name: "The Wandering Inn",
  hosts: ["wanderinginn.com"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
