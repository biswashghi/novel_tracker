import { decodeEntities, PUBLIC_SLUG } from "../helpers.js";

export const chapters = {
  idPattern: PUBLIC_SLUG,
  buildUrl: (id) => "https://re-library.com/translations/" + id + "/",
  parse(html, url) {
    const content = html.split('class="entry-content">')[1]?.split("</article>")[0] || "";
    const entries = new Map();
    for (const [, href, label] of content.matchAll(/<a [^>]*href="([^"?#]+)"[^>]*>([^<]+)<\/a>/g)) {
      const link = new URL(href, url);
      const key = link.pathname.replace(/\/$/, "");
      if (
        !link.href.startsWith(url) ||
        !/\/(?:chapter|episode|prologue|epilogue|interlude|extra|side-story)(?:-[^/]+)?$/i.test(key)
      )
        continue;
      entries.set(key, { key, url: link.href, label: decodeEntities(label), publishedAt: "" });
    }
    return [...entries.values()];
  }
};
