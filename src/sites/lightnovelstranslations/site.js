import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/novel\/([^/]+)/),
  chapter: chapterPath(/^(\/novel\/[^/]+\/[^/]+)\/?$/)
};

export default defineSite({
  id: "lightnovelstranslations",
  name: "Light Novels Translations",
  hosts: ["lightnovelstranslations.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 360, spacingSeconds: 60 }
});
