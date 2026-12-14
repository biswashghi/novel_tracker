import { PUBLIC_SLUG } from "../helpers.js";

export const chapters = {
  idPattern: PUBLIC_SLUG,
  homeOnly: true,
  buildUrl: (id) => "https://konkon.ink/read/" + id,
  parse(html, url) {
    const json = html.match(/<script [^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    if (!json) return [];
    // Nuxt references other values by array index. Follow only this book's volumes.
    const data = JSON.parse(json);
    const work = data.find((item) => item?.chapters_pagination && data[item.slug] === url.split("/").at(-1));
    if (!work) return [];
    const pages = data[work.chapters_pagination];
    if (data[pages.last_page] !== 1) return [];
    const rows = data[work.volumes].flatMap((v) => data[data[v].chapters]);
    if (rows.length !== data[pages.total]) return [];
    return rows
      .map((ref) => data[ref])
      .filter((row) => data[row.is_locked] === false && data[row.status] === "published")
      .map((row) => ({
        key: String(data[row.id]),
        label: data[row.title],
        publishedAt: "",
        url: "https://konkon.ink/read/chapter/" + data[row.id] + "/" + data[row.slug]
      }));
  }
};
