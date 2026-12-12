import { test, expect, extensionUrl, mockSitePage } from './fixtures/extension.js';

const HOME = 'https://www.royalroad.com/fiction/12345/long-fiction';
const CHAPTER = `${HOME}/chapter/700/chapter-7`;
const paragraphs = Array.from({ length: 120 }, (_, index) =>
  `<p>Paragraph ${index + 1}: the caravan kept moving through the long valley while the story went on and on.</p>`).join('');
const CHAPTER_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Chapter 7: The Long Road</title>
  <meta property="og:title" content="Long Fiction"><link rel="canonical" href="${HOME}"></head>
  <body><h1 class="fic-title">Long Fiction</h1><h1 class="chapter-title">Chapter 7: The Long Road</h1>
  <div class="chapter-content">${paragraphs}</div></body></html>`;

const storedPosition = (page) => page.evaluate((url) => chrome.runtime.sendMessage({ type: 'novel-tracker:reading-position', payload: { url } }), CHAPTER);

test('leaving a chapter part-way and reopening it returns to the same paragraph', async ({ context, extensionId }) => {
  const library = await context.newPage();
  await library.goto(extensionUrl(extensionId, 'options.html'));
  await library.evaluate(async (payload) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-upsert', payload }), {
    title: 'Long Fiction', sourceSite: 'royalroad.com', novelHomeUrl: HOME, lastReadChapterUrl: CHAPTER, lastReadChapterLabel: 'Chapter 7: The Long Road'
  });

  await mockSitePage(context, CHAPTER, CHAPTER_HTML);
  const reader = await context.newPage();
  await reader.goto(CHAPTER);
  await reader.locator('p', { hasText: 'Paragraph 60:' }).evaluate((node) => node.scrollIntoView({ block: 'start' }));
  await reader.goto('about:blank');

  await expect.poll(() => storedPosition(library)).toMatchObject({ url: CHAPTER, paragraph: 59 });

  // Reopened with paragraphs added above, as ads or an author's note would:
  // only the paragraph's text finds the place now.
  const extra = Array.from({ length: 5 }, (_, index) => `<p>Inserted note ${index + 1}, long enough to count as a paragraph of the chapter.</p>`).join('');
  await context.unroute(`${new URL(CHAPTER).origin}/**`);
  await mockSitePage(context, CHAPTER, CHAPTER_HTML.replace('<div class="chapter-content">', `<div class="chapter-content">${extra}`));
  await reader.goto(CHAPTER);
  await expect.poll(() => reader.evaluate(() => {
    const target = [...document.querySelectorAll('p')].find((node) => node.textContent.startsWith('Paragraph 60:'));
    return Math.abs(target.getBoundingClientRect().top) < 5;
  })).toBe(true);
});
