import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/b\/([^/]+)/),
  chapter: chapterPath(/^\/b\/[^/]+\/([^/]+)\/?$/)
};

export default defineSite({
  id: "novelbin",
  kindleReader: true,
  name: "NovelBin",
  homeCover: {
    path: /^\/b\/[^\/]+\/?$/,
    selector: () => ".book img"
  },
  hosts: ["novelbin.com"],
  identity,
  policy: { reason: "Public book index unavailable during verification." }
});
