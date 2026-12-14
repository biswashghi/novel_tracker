export const chapters = {
  buildUrl: (id) => "https://kakuyomu.jp/works/" + id,
  parse(body, url) {
    const json = body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    if (!json) return [];
    const state = JSON.parse(json).props.pageProps.__APOLLO_STATE__;
    const work = state["Work:" + url.split("/").at(-1)];
    const entries = [];
    for (const group of work?.tableOfContentsV2 || []) {
      for (const ref of state[group.__ref].episodeUnions) {
        const episode = state[ref.__ref];
        if (!episode || ref.__ref !== "Episode:" + episode.id || !/^\d+$/.test(episode.id)) return [];
        entries.push({
          key: episode.id,
          url: url + "/episodes/" + episode.id,
          label: episode.title,
          publishedAt: episode.publishedAt
        });
      }
    }
    return entries.length === work?.publicEpisodeCount ? entries : [];
  }
};
