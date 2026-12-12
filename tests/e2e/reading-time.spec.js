import { test, expect, extensionUrl, mockSitePage } from './fixtures/extension.js';

const HOME = 'https://www.royalroad.com/fiction/12345/timed-fiction';
const CHAPTER = `${HOME}/chapter/900/chapter-9`;
const CHAPTER_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Chapter 9: Timed</title>
  <meta property="og:title" content="Timed Fiction"><link rel="canonical" href="${HOME}"></head>
  <body><h1 class="fic-title">Timed Fiction</h1><h1 class="chapter-title">Chapter 9: Timed</h1>
  <div class="chapter-content">${'<p>Some reading for a few seconds of the timer.</p>'.repeat(60)}</div></body></html>`;

test('time spent reading a tracked chapter is recorded against its novel when the page is left', async ({ context, extensionId, serviceWorker }) => {
  const library = await context.newPage();
  await library.goto(extensionUrl(extensionId, 'options.html'));
  const novel = await library.evaluate(async (payload) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-upsert', payload }), {
    title: 'Timed Fiction', sourceSite: 'royalroad.com', novelHomeUrl: HOME, lastReadChapterUrl: CHAPTER, lastReadChapterLabel: 'Chapter 9: Timed'
  });

  await mockSitePage(context, CHAPTER, CHAPTER_HTML);
  const reader = await context.newPage();
  await reader.goto(CHAPTER);
  for (let second = 0; second < 4; second += 1) {
    await reader.mouse.wheel(0, 200);
    await reader.waitForTimeout(1000);
  }
  await reader.goto('about:blank');

  await expect.poll(() => serviceWorker.evaluate(async (id) =>
    (await chrome.storage.local.get('novel-tracker:reading-time'))['novel-tracker:reading-time']?.novels?.[id]?.seconds || 0, novel.id))
    .toBeGreaterThanOrEqual(2);
});
