import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";
export { parseChapterIndex } from "./chapters.js";

const identity = {
  work: pathId(/\/works\/(\d+)(?:\/|$)/),
  chapter: pathId(/\/chapters\/(\d+)/)
};

export default defineSite({
  id: "archiveofourown",
  name: "Archive of Our Own",
  hosts: ["archiveofourown.org"],
  shortName: "AO3",
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 180, spacingSeconds: 60, timeoutSeconds: 25 }
});
