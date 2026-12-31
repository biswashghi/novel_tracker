import { defineSite, slowIndexPolicy } from "../defaults.js";
import { pathMatch, queryId } from "../helpers.js";
import { chapters } from "./chapters.js";

// /en/fantasy/tower-of-god/list?title_no=95 and
// /en/fantasy/tower-of-god/season-1-ep-0/viewer?title_no=95&episode_no=1.
// Nothing keeps Canvas (reader-published) numbers apart from originals, so
// Canvas IDs carry a prefix.
const SERIES = /^\/[a-z-]+\/([a-z0-9-]+)\/[^/]+\/(?:list|[^/]+\/viewer)\/?$/i;
// Digits only, ignoring anything a share link appends to the value.
const digits = (read, max) => (url) => read(url).match(new RegExp(`^[1-9]\\d{0,${max}}(?!\\d)`))?.[0] || "";
const titleNo = digits(queryId(SERIES, "title_no"), 9);
const episodeNo = digits(queryId(SERIES, "episode_no"), 6);

const identity = {
  work(url) {
    const id = titleNo(url);
    if (!id) return "";
    return pathMatch(url, SERIES)[1].toLowerCase() === "canvas" ? "canvas-" + id : id;
  },
  chapter: (url) => titleNo(url) && episodeNo(url)
};

export default defineSite({
  id: "webtoons",
  kindleReader: false,
  name: "WEBTOON",
  hosts: ["webtoons.com"],
  sourceHost: "m.webtoons.com",
  identity,
  newChapters: chapters,
  policy: slowIndexPolicy
});
