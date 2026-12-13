import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";
import { chapters } from "./chapters.js";
export { parseNovelPage } from "./chapters.js";

const identity = {
  work: pathId(/^\/novel\/([^/]+)/),
  chapter: chapterPath(/^\/novel\/[^/]+\/([^/]+)/)
};

export default defineSite({
  id: "wuxiaworld",
  name: "Wuxiaworld",
  hosts: ["wuxiaworld.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 60, spacingSeconds: 45 }
});
