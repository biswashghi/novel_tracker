import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/book\/[^/]+_(\d+)(?:\/|$)/),
  chapter: pathId(/^\/book\/[^/]+\/(?:[^/]+_)?(\d+)\/?$/)
};

export default defineSite({
  id: "webnovel",
  // The anonymous reader receives a verification page. Keep the browser link.
  kindleReader: { enabled: false, extraHosts: ["www.webnovel.com", "m.webnovel.com"] },
  name: "Webnovel",
  homeCover: {
    path: /^\/book\/[^\/]+_\d+\/?$/,
    selector: (id) => `img[src*="/bookcover/${id}/"], img[data-src*="/bookcover/${id}/"]`
  },
  hosts: ["webnovel.com"],
  identity,
  policy: { reason: "Public catalog access challenged. The reader loads chapters dynamically." }
});
