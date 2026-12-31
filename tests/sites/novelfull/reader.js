export default {
  kindle: "browser",
  home: "/test-book.html",
  path: "/test-book/chapter-{n}.html",
  header: '<h2><a class="truyen-title" href="/test-book.html">Test Book</a></h2>' +
    '<h1 class="chapter"><span class="chapter-title">Test Book - Chapter {n}</span></h1>',
  reader: '<div id="chapter-content">{body}</div>',
  delayedReader: true
};
