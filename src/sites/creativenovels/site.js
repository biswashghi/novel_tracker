import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/(\d+)(?:\/|$)/),
  chapter: chapterPath(/^\/\d+\/([^/]+)\/?$/)
};

export default defineSite({
  id: "creativenovels",
  kindleReader: true,
  name: "Creative Novels",
  homeCover: {
    path: /^\/\d+\/?$/,
    selector: () => ".novel-cover img"
  },
  hosts: ["creativenovels.com"],
  identity,
  policy: { reason: "Public series request timed out." }
});
