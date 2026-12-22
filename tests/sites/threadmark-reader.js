export default {
  home: "/threads/test-book.123/",
  path: "/threads/test-book.123/page-{n}#post-10{n}",
  header: '<h1 class="p-title-value">Test Book</h1>',
  reader:
    '<div style="height:1400px">Earlier replies</div><a id="post-10{n}"></a><article class="message threadmark-category-1" id="js-post-10{n}"><span class="threadmarkLabel">Chapter {n}</span><div class="message-body"><div class="bbWrapper">{body}</div></div></article>',
  async afterChapter({ reader, library, expect }) {
    await reader.evaluate(() => {
      const next = document.querySelector("#js-post-102").cloneNode(true);
      next.id = "js-post-103";
      next.querySelector(".threadmarkLabel").textContent = "Chapter 3";
      document.body.append(next);
      location.hash = "post-103";
    });
    await expect.poll(async () => (await library())[0]?.lastReadChapterLabel).toBe("Chapter 3");
    expect((await library())[0].lastReadChapterUrl).toBe(reader.url());
  }
};
