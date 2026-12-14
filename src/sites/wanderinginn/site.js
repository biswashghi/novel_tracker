import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";
import { chapters } from "./chapters.js";

const bookPage = pathId(/^\/(table-of-contents|20\d\d\/\d\d\/\d\d\/[^/]+)\/?$/);
const identity = {
  work: (url) => (bookPage(url) ? "inn" : ""),
  chapter: pathId(/^(\/20\d\d\/\d\d\/\d\d\/[^/]+)\/?$/)
};

export default defineSite({
  id: "wanderinginn",
  name: "The Wandering Inn",
  hosts: ["wanderinginn.com"],
  subdomains: false,
  identity,
  newChapters: chapters,
  policy: { minimumMinutes: 360, spacingSeconds: 90 }
});
