import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/((?:novels|series)\/[^/]+)/),
  chapter: pathId(/^\/(?:novels|series)\/[^/]+\/(\d+(?:\.\d+)?)\/?$/)
};

export default defineSite({
  id: "chikari",
  kindleReader: false,
  kindleCompatible: false,
  name: "Chikari",
  hosts: ["chikari.moe"],
  // chikari.moe only: its subdomains are other services.
  subdomains: false,
  identity,
  policy: { reason: "Chapter lists require client rendering." }
});
