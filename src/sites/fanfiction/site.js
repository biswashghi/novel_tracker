import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/s\/(\d+)(?:\/|$)/),
  chapter: pathId(/^\/s\/\d+\/(\d+)(?:\/[^/]+)?\/?$/)
};

export default defineSite({
  id: "fanfiction",
  name: "FanFiction.net",
  hosts: ["www.fanfiction.net", "m.fanfiction.net"],
  subdomains: false,
  identity,
  policy: { reason: "The public index returned an access challenge." }
});
