import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/story\/(\d+)(?:-|\/|$)/),
  chapter: pathId(/^\/(\d+)(?:-[^/]+)?\/?$/)
};

export default defineSite({
  id: "wattpad",
  name: "Wattpad",
  hosts: ["wattpad.com"],
  newChapters: chapters,
  identity
});
