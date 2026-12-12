import { pathMatch } from "../helpers.js";

export function parseParts(json) {
  let story;
  try {
    story = JSON.parse(json);
  } catch {
    return [];
  }
  return (Array.isArray(story?.parts) ? story.parts : [])
    .filter((part) => part?.id && part.url)
    .map((part) => ({ key: String(part.id), url: part.url, label: String(part.title || ""), publishedAt: part.createDate || "" }));
}

export default {
  id: "wattpad",
  name: "Wattpad",
  hosts: ["wattpad.com"],
  newChapters: {
    // The story API lists every part.
    feedUrl: (novel) => {
      const id = pathMatch(novel.novelHomeUrl, /^\/story\/(\d+)/)?.[1];
      return id && `https://www.wattpad.com/api/v3/stories/${id}?fields=parts(id,title,url,createDate)`;
    },
    chapterKey: (url) => pathMatch(url, /^\/(\d+)-/)?.[1] || "",
    parse: parseParts
  }
};
