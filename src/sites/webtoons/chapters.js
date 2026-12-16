// The mobile site's episode API answers by series ID alone, for originals
// and Canvas, without the redirect the list pages need.
const API = "https://m.webtoons.com/api/v1/";

export function parseEpisodes(json, feedUrl, now = Date.now()) {
  let result;
  try {
    result = JSON.parse(json)?.result;
  } catch {
    return [];
  }
  const title = new URL(feedUrl).pathname.split("/")[4];
  // A list cut short would end before the newest episode.
  if (!Array.isArray(result?.episodeList) || result.nextCursor) return [];
  const entries = [];
  for (const episode of result.episodeList) {
    const link = new URL(String(episode?.viewerLink || ""), "https://www.webtoons.com");
    const released = Number(episode?.exposureDateMillis);
    if (link.searchParams.get("title_no") !== title || link.searchParams.get("episode_no") !== String(episode.episodeNo)) return [];
    // Fast Pass episodes are listed before their free release.
    if (!Number.isFinite(released) || released > now) continue;
    entries.push({ key: String(episode.episodeNo), url: link.href, label: String(episode.episodeTitle || ""), publishedAt: new Date(released).toISOString() });
  }
  return entries;
}

export const chapters = {
  idPattern: /^(?:canvas-)?[1-9]\d{0,9}$/,
  buildUrl: (id) => id.startsWith("canvas-")
    ? `${API}canvas/${id.slice(7)}/episodes?pageSize=99999`
    : `${API}webtoon/${id}/episodes?pageSize=99999`,
  parse: parseEpisodes
};
