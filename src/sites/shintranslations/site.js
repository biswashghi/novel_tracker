import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/series\/([^/]+)/),
  chapter: pathId(/^\/(?:chapter\/)?([^/]*(?:chapter|vol)-\d+[^/]*)\/?$/),
  ordinal(label, url, parse) {
    const value = parse(label, url);
    const route = parse("", url);
    return value && route?.chapter === value.chapter ? { ...route, ...value } : value;
  }
};

export default defineSite({
  id: "shintranslations",
  kindleReader: true,
  name: "Shin Translations",
  hosts: ["shintranslations.com"],
  identity,
  policy: { reason: "Series pages contain partial lists with mixed volume ordering." }
});
