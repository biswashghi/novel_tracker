import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/fiction\/(\d+)(?:\/|$)/),
  chapter: pathId(/^\/fiction\/(?:\d+\/[^/]+\/(?:chapter\/)?|chapter\/)(\d+)(?:\/[^/]+)?\/?$/),
  ordinal(label, url, parse) {
    // A batch label such as CH_14.35 (565) names a chapter and part.
    return parse(String(label || "").replace(/^ch_(?=\d)/i, "Chapter "), url);
  }
};

export default defineSite({
  id: "royalroad",
  // The anonymous reader receives a verification page. Keep the browser link.
  kindleReader: { enabled: false, extraHosts: ["www.royalroad.com"] },
  name: "Royal Road",
  homeCover: {
    path: /^\/fiction\/\d+\/[^\/]+\/?$/,
    selector: () => ".fiction-cover img, img.thumbnail"
  },
  hosts: ["royalroad.com"],
  newChapters: chapters,
  identity
});
