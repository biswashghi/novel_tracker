import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/novel\/([^/]+)/),
  chapter: chapterPath(/^\/novel\/[^/]+\/([^/]+)\/?$/)
};

export default defineSite({
  id: "wuxiaworld",
  kindleReader: { extraHosts: ["www.wuxiaworld.com"] },
  name: "Wuxiaworld",
  homeCover: {
    path: /^\/novel\/[^\/]+\/?$/,
    selector: () => "img[src*='/images/covers/']"
  },
  hosts: ["wuxiaworld.com"],
  newChapters: chapters,
  identity,
  policy: { spacingSeconds: 45 }
});
