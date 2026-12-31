import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/series\/(\d+)\/?$/),
  chapter: pathId(/^\/episode\/(\d+)\/?$/)
};

export default defineSite({
  id: "tapas",
  kindleReader: true,
  name: "Tapas",
  hosts: ["tapas.io"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
