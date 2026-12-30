import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/read\/(?!chapter\/)([^/]+)\/?$/),
  chapter: pathId(/^\/read\/chapter\/(\d+)\/[^/]+\/?$/)
};

export default defineSite({
  id: "konkon",
  kindleCompatible: false,
  kindleReader: { paragraphs: "p", apiHost: "api-k.konkon.ink" },
  name: "Konkon",
  hosts: ["konkon.ink"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
