import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/novels\/(\d+)\/?$/),
  chapter: pathId(/^\/chapters\/(\d+)\/?$/)
};

export default defineSite({
  id: "honeyfeed",
  kindleReader: { enabled: false },
  name: "Honeyfeed",
  hosts: ["www.honeyfeed.fm"],
  subdomains: false,
  identity,
  policy: { reason: "The public index returned an access challenge." }
});
