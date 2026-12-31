import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const identity = {
  work: pathId(/^\/story\/(\d+)(?:-|\/|$)/),
  chapter: pathId(/^\/(\d+)(?:-[^/]+)?\/?$/)
};

export default defineSite({
  id: "wattpad",
  kindleReader: { extraHosts: ["www.wattpad.com"] },
  name: "Wattpad",
  homeCover: {
    path: /^\/story\/\d+(?:-[^\/]+)?\/?$/,
    selector: (id) => `img[src*="/cover/${id}-"], img[data-src*="/cover/${id}-"]`
  },
  hosts: ["wattpad.com"],
  newChapters: chapters,
  identity
});
