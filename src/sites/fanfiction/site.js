import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  ordinal(label, url, parse) {
    const number = identity.chapter(url);
    return number ? parse("Chapter " + number, url) : parse(label, url);
  },
  work: pathId(/^\/s\/(\d+)(?:\/|$)/),
  chapter: pathId(/^\/s\/\d+\/(\d+)(?:\/[^/]+)?\/?$/)
};

export default defineSite({
  id: "fanfiction",
  kindleReader: { enabled: false },
  name: "FanFiction.net",
  homeCover: {
    path: /^\/s\/\d+\/?$/,
    selector: () => "#profile_top img.cimage"
  },
  hosts: ["www.fanfiction.net", "m.fanfiction.net"],
  subdomains: false,
  identity,
  policy: { reason: "The public index returned an access challenge." }
});
