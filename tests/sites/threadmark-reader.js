function article(number, content, next = "") {
  return `<article class="message threadmark-category-1" id="js-post-10${number}">
    <span class="threadmarkLabel">Chapter ${number}</span>${next}
    <div class="message-body"><div class="bbWrapper">${content}</div></div></article>`;
}

const forward = '<a class="threadmark-control threadmark-control--next" href="/threads/test-book.123/page-2#post-102">→</a>';

export default {
  home: "/threads/test-book.123/",
  path: "/threads/test-book.123/page-{n}#post-10{n}",
  header: '<h1 class="p-title-value">Test Book</h1><a href="#post-999">Next page</a>',
  prose: lines => lines.join("<br><br>").replace(/^(\w+)/, "<i>$1</i>"),
  reader: '<div style="height:1400px">Earlier replies</div><a id="post-10{n}"></a>' +
    article("{n}", "{body}", forward),
  finalReader: article(1, "Earlier chapter", forward) +
    article(2, "<blockquote>Quoted reply</blockquote>{body}<span aria-hidden=\"true\">Hidden</span>"),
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
