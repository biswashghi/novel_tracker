import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/((?:novels|series)\/[^/]+)/),
  chapter: pathId(/^\/(?:novels|series)\/[^/]+\/(\d+(?:\.\d+)?)\/?$/)
};

export default defineSite({
  id: "chikari",
  kindleCompatible: false,
  kindleReader: { paragraphs: "p", path: /^\/novels\//, post: "/s/g" },
  name: "Chikari",
  hosts: ["chikari.moe"],
  // chikari.moe only: its subdomains are other services.
  subdomains: false,
  identity,
  policy: { reason: "Chapter lists require client rendering." }
});
