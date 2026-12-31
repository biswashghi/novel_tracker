import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/book\/([^/]+)/),
  chapter: pathId(/^\/book\/[^/]+\/(chapter-[^/]+)\/?$/)
};

export default defineSite({
  id: "novelfire",
  kindleReader: true,
  name: "NovelFire",
  homeCover: {
    path: /^\/book\/[^\/]+\/?$/,
    selector: () => ".novel-cover img, .book-cover img"
  },
  hosts: ["novelfire.net"],
  identity,
  policy: { reason: "Public book index returned an access challenge." }
});
