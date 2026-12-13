import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/([^/]+?)(?:\.html$|\/[^/]+\.html$)/),
  chapter: pathId(/^(\/[^/]+\/[^/]+\.html)\/?$/)
};

export default defineSite({
  id: "readnovelfull",
  name: "ReadNovelFull",
  hosts: ["readnovelfull.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 360, spacingSeconds: 60 }
});
