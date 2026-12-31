import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/(?:read|series)\/(\d+)(?:-|\/|$)/),
  chapter: pathId(/\/chapter\/(\d+)\/?$/),
  ordinal(label, url, parse) {
    // A synthesized "Chapter <database id>" is not a published number.
    return label === "Chapter " + identity.chapter(url) ? null : parse(label, url);
  }
};

export default defineSite({
  id: "scribblehub",
  // The anonymous reader receives a verification page. Keep the browser link.
  kindleReader: { enabled: false, extraHosts: ["www.scribblehub.com"] },
  name: "ScribbleHub",
  homeCover: {
    path: /^\/series\/\d+\/[^\/]+\/?$/,
    selector: () => ".fic_image img, .series-cover img"
  },
  hosts: ["scribblehub.com"],
  identity,
  policy: { reason: "Public series page returned an access challenge." }
});
