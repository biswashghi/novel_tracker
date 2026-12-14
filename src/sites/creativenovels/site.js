import { defineSite } from "../defaults.js";
import { chapterPath, pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/(\d+)(?:\/|$)/),
  chapter: chapterPath(/^\/\d+\/([^/]+)\/?$/)
};

export default defineSite({
  id: "creativenovels",
  name: "Creative Novels",
  hosts: ["creativenovels.com"],
  identity,
  policy: { reason: "Public series request timed out." }
});
