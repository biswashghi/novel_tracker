export default {
  home: '/book/test-book_123',
  path: '/book/test-book_123/chapter-{n}_10{n}',
  header: '<a href="/book/test-book_123">Test Book</a>',
  reader: '<div data-cid="999"><h1>Other chapter</h1><p>Another chapter should never contribute to the saved position.</p></div><div data-cid="10{n}"><h1>Chapter {n}</h1>{body}</div>',
  prefix: 'www.',
  async afterResume({ reader, library, expect }) {
    // The site already rendered the neighboring chapter. Only the URL changes.
    await reader.evaluate(() => {
      document.querySelector('[data-cid="999"]').scrollIntoView();
      history.replaceState(null, "", "/book/test-book_123/other_999");
    });
    await expect.poll(async () => (await library())[0]?.lastReadChapterLabel).toBe("Other chapter");
  }
};
