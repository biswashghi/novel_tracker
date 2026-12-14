import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/series\/(\d+)\/?$/),
  chapter: pathId(/^\/episode\/(\d+)\/?$/)
};

export default defineSite({
  id: "tapas",
  name: "Tapas",
  hosts: ["tapas.io"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: { minimumMinutes: 360, spacingSeconds: 90 }
});
