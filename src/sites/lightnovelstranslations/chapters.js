import { latestLink, PUBLIC_SLUG } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://lightnovelstranslations.com/novel/${id}/`,
  idPattern: PUBLIC_SLUG,
  homeOnly: true,
  parse: (html, url) => latestLink(html, url, 'class="latest_release_chapter"', new URL(url).pathname)
};
