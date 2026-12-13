import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";
export { parseFeed } from "./chapters.js";

const identity = {
  work: pathId(/^\/fiction\/(\d+)(?:\/|$)/),
  chapter: pathId(/\/chapter\/(\d+)/),
  ordinal(label, url, parse) {
    // A batch label such as CH_14.35 (565) names a chapter and part.
    return parse(String(label || "").replace(/^ch_(?=\d)/i, "Chapter "), url);
  }
};

export default defineSite({
  id: "royalroad",
  name: "Royal Road",
  hosts: ["royalroad.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 60, spacingSeconds: 30 }
});
