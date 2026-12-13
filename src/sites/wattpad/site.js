import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";
export { parseParts } from "./chapters.js";

const identity = {
  work: pathId(/^\/story\/(\d+)(?:-|\/|$)/),
  chapter: pathId(/^\/(\d+)-/)
};

export default defineSite({
  id: "wattpad",
  name: "Wattpad",
  hosts: ["wattpad.com"],
  newChapters: chapters,
  identity,
  policy: { minimumMinutes: 60, spacingSeconds: 30 }
});
