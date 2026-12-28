import { test, expect, extensionUrl, stubActiveTab } from './fixtures/extension.js';

const HOME_URL = 'https://www.royalroad.com/fiction/12345/test-fiction';
const story = Array.from({ length: 80 }, (_, index) => `<p>Line ${index + 1} of a chapter long enough to scroll through.</p>`).join('');

function chapterHtml(number) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Chapter ${number}: Part ${number}</title>
    <meta property="og:title" content="Test Fiction"><link rel="canonical" href="${HOME_URL}"></head>
    <body><h1 class="fic-title">Test Fiction</h1><h1 class="chapter-title">Chapter ${number}: Part ${number}</h1>
    <div class="chapter-content">${story}</div><footer>${story}</footer></body></html>`;
}

test('with "count once mostly read" on, the bookmark moves at the end of the chapter, not when it opens', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  await context.route('https://www.royalroad.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: chapterHtml(new URL(route.request().url()).pathname.endsWith('/7') ? 7 : 8) }));

  const sitePage = await context.newPage();
  await sitePage.goto(`${HOME_URL}/7`);
  const popupPage = await context.newPage();
  await stubActiveTab(popupPage, serviceWorker, `${HOME_URL}/7`);
  await popupPage.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(popupPage.locator('#title')).toHaveValue('Test Fiction', { timeout: 15_000 });
  await popupPage.locator('#save-button').click();
  await expect(popupPage.locator('#status-message')).toContainText(/Added to your library|Bookmark updated/i);
  await popupPage.close();

  await serviceWorker.evaluate(() => chrome.storage.local.set({ 'novel-tracker:reading-settings': { countWhenMostlyRead: true } }));
  const library = async () => JSON.stringify(await serviceWorker.evaluate(() => chrome.storage.local.get(null)));

  await sitePage.goto(`${HOME_URL}/8`);
  await sitePage.waitForTimeout(2000);
  expect(await library()).not.toContain('/test-fiction/8');

  await sitePage.evaluate(() => document.querySelector(".chapter-content").scrollIntoView({ block: "end" }));
  await expect.poll(library, { timeout: 20_000 }).toContain('/test-fiction/8');
  await expect.poll(() => serviceWorker.evaluate(async () => {
    const record = (await chrome.storage.local.get("novel-tracker:reading-time"))["novel-tracker:reading-time"];
    return Object.values(record?.novels || {}).some((novel) => novel.chapters.some((chapter) =>
      chapter.url.endsWith("/test-fiction/8") && chapter.seconds >= 1));
  })).toBe(true);
});
