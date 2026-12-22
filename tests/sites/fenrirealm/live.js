export default [{
  site: "Fenrir Realm",
  layout: [".reader-area"],
  locked: async (page) => /confirm you.re human/i.test(await page.locator(".reader-area").first().innerText()),
  novels: [{
    url: "https://fenrirealm.com/series/how-could-the-villainous-young-master-be-a-saintess/vol-3/1",
    novelHomeUrl: "https://fenrirealm.com/series/how-could-the-villainous-young-master-be-a-saintess",
    title: "How Could the Villainous Young Master Be a Saintess?",
    lastReadChapterLabel: "Chapter 1"
  }, {
    url: "https://fenrirealm.com/series/how-could-the-villainous-young-master-be-a-saintess/vol-2/1",
    novelHomeUrl: "https://fenrirealm.com/series/how-could-the-villainous-young-master-be-a-saintess",
    title: "How Could the Villainous Young Master Be a Saintess?",
    lastReadChapterLabel: "Chapter 1"
  }]
}];
