import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/([^/]+?)(?:\.html$|\/[^/]+\.html$)/),
  chapter: chapterPath(/^(\/[^/]+\/[^/]+\.html)\/?$/)
};

export default defineSite({
  id: "readnovelfull",
  kindleReader: true,
  name: "ReadNovelFull",
  homeCover: {
    path: /^\/[^\/]+\.html$/,
    selector: () => ".book img"
  },
  hosts: ["readnovelfull.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 360, spacingSeconds: 60 }
});
