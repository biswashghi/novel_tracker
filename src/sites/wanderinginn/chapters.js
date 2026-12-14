import { decodeEntities } from "../helpers.js";

export const chapters = {
  idPattern: /^inn$/,
  buildUrl: () => "https://wanderinginn.com/table-of-contents/",
  parse(html) {
    const entries = [];
    for (const [, key, label] of html.matchAll(
      /class="body-web table-cell">\s*<a href="https:\/\/wanderinginn\.com(\/20\d\d\/\d\d\/\d\d\/[^/"]+)\/">([^<]+)<\/a>/g
    )) {
      entries.push({ key, url: "https://wanderinginn.com" + key + "/", label: decodeEntities(label), publishedAt: "" });
    }
    return entries;
  }
};
