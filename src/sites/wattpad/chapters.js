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

export const chapters = {
  // The story API lists every part.
  buildUrl: (id) => `https://www.wattpad.com/api/v3/stories/${id}?fields=parts(id,title,url,createDate)`,
  homeOnly: true,
  parse: parseParts
};
