// Shared inputs only. Expected identities and parser output stay in tests.
export async function readerFixture(site) {
  const fixture = (await import(`./${site.id}/reader.js`)).default;
  const { prefix = "", home, path, index = home, post } = fixture;
  const origin = "https://" + prefix + site.hosts[0];
  const chapter = n => origin + path.replaceAll("{n}", n);
  const homeUrl = origin + home;
  const createNovel = (n, novelHomeUrl = post ? chapter(n) : homeUrl) => ({
    title: "Test Book", sourceSite: site.hosts[0], novelHomeUrl, lastReadChapterUrl: chapter(n)
  });
  const otherWork = fixture.otherWork || (value => value.replace("test-book", "another-title").replace(/\d+/g, "888"));
  return { ...fixture, origin, chapter, homeUrl, indexUrl: origin + index, createNovel, otherWork };
}
