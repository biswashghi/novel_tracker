export const chapters = {
  idPattern: /^n\d{4}[a-z]{1,2}$/,
  buildUrl: (id) => "https://api.syosetu.com/novelapi/api/?out=json&of=n-ga&ncode=" + id,
  parse(body, feedUrl) {
    const id = new URL(feedUrl).searchParams.get("ncode");
    const [meta, work] = JSON.parse(body);
    const total = work?.general_all_no;
    if (
      meta?.allcount !== 1 ||
      work?.ncode?.toLowerCase() !== id ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      total > 5000
    )
      return [];
    // The public series reader addresses each episode by its one-based position.
    return Array.from({ length: total }, (_, i) => ({
      key: String(i + 1),
      url: "https://ncode.syosetu.com/" + id + "/" + (i + 1) + "/",
      label: "Chapter " + (i + 1),
      publishedAt: ""
    }));
  }
};
