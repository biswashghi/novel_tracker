import { latestLink, PUBLIC_SLUG } from "../helpers.js";

export const chapters = {
  buildUrl: (id) => `https://readnovelfull.com/${id}.html`,
  idPattern: PUBLIC_SLUG,
  homeOnly: true,
  parse: (html, url) => latestLink(html, url, 'class="l-chapter"', new URL(url).pathname.replace(/\.html$/, "/"))
};
