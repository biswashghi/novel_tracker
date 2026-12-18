const episode = (n) => ({
  episodeNo: n,
  episodeTitle: "Episode " + n,
  viewerLink: `/en/fantasy/test-book/episode-${n}/viewer?title_no=95&episode_no=${n}`,
  exposureDateMillis: Date.UTC(2026, 0, n)
});

export default JSON.stringify({ result: { episodeList: [episode(1), episode(2)], nextCursor: 0 } });
