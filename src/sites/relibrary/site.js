import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/translations\/([^/]+)/),
  chapter: pathId(
    /^(\/translations\/[^/]+\/(?:[^/]+\/)*(?:chapter|episode|prologue|epilogue|interlude|extra|side-story)(?:-[^/]+)?)\/?$/i
  )
};

export default defineSite({
  id: "relibrary",
  name: "Re:Library",
  hosts: ["re-library.com"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: { minimumMinutes: 360, spacingSeconds: 90 }
});
