import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/works\/(\d+)(?:\/|$)/),
  chapter: pathId(/^\/works\/\d+\/episodes\/(\d+)\/?$/)
};

export default defineSite({
  id: "kakuyomu",
  name: "Kakuyomu",
  hosts: ["kakuyomu.jp"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: { minimumMinutes: 360, spacingSeconds: 90 }
});
