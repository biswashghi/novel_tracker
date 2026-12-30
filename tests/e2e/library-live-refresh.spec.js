import { test, expect } from './fixtures/extension.js';
import { chapterHtml, chapterUrl, HOME_URL } from './fixtures/chapter.js';
import { openPopup } from './fixtures/popup.js';
import { openLibrary } from './fixtures/library.js';

async function trackAtChapter7({ context, extensionId, serviceWorker }) {
  await context.route('https://www.royalroad.com/**', async (route) => {
    const number = Number(new URL(route.request().url()).pathname.split('/').pop()) || 7;
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: chapterHtml({ number }) });
  });

  const sitePage = await context.newPage();
  await sitePage.goto(chapterUrl(7));

  const popupPage = await openPopup({ context, extensionId, serviceWorker }, chapterUrl(7));
  await expect(popupPage.locator('#title')).toHaveValue('Test Fiction');
  await popupPage.locator('#save-button').click();
  await expect(popupPage.locator('#status-message')).toContainText(/Added to your library/);
  await popupPage.close();

  const optionsPage = await openLibrary({ context, extensionId });
  const card = optionsPage.locator('.card', { hasText: 'Test Fiction' });
  await expect(card.locator('.chapter-pill')).toHaveText(/Chapter 7/);

  return { sitePage, optionsPage, card };
}

test('auto-progress updates the open library, stats and expanded history without a reload', async ({ context, extensionId, serviceWorker }) => {
  const { sitePage, card, optionsPage } = await trackAtChapter7({ context, extensionId, serviceWorker });

  // Keep reading in the other tab: the real content script moves the bookmark.
  await sitePage.goto(chapterUrl(8));

  await expect(card.locator('.chapter-pill')).toHaveText(/Chapter 8/, { timeout: 20_000 });
  await expect(card.locator('.progress-count')).toHaveText('2 chapters read');
  await expect(optionsPage.locator('#stat-week')).toHaveText('2');

  await card.locator('.card-toggle').click();
  const links = card.locator('.history-item a');
  await expect(links).toHaveCount(0);
  await card.locator('details.history summary').click();
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute('href', chapterUrl(8));
  await expect(card.locator('details.history')).toHaveAttribute('open', '');

  // The popup captures chapter 8 as the current bookmark. Updating details
  // from the book page must not restore it once another tab has advanced.
  const home = await context.newPage();
  await home.goto(HOME_URL);
  const popup = await openPopup({ context, extensionId, serviceWorker }, HOME_URL);
  await expect(popup.locator('#save-button')).toHaveText(/Update details/);
  await expect(popup.locator('#status-message')).toContainText('Chapter 8');

  await sitePage.goto(chapterUrl(9));
  await expect(card.locator('.chapter-pill')).toHaveText(/Chapter 9/, { timeout: 20_000 });
  await expect(card.locator('details.history')).toHaveAttribute('open', '');
  await expect(card.locator('details.history summary')).toContainText('History (3)');
  await expect(links).toHaveCount(3);
  await expect(links.first()).toHaveAttribute('href', chapterUrl(9));
  await popup.locator('#save-button').click();
  await expect(popup.locator('#status-message')).toContainText(/Details saved.*Chapter 9/);
});

test('a live update waits while a novel is being edited, then catches up', async ({ context, extensionId, serviceWorker }) => {
  const { sitePage, card } = await trackAtChapter7({ context, extensionId, serviceWorker });

  await card.locator('.card-toggle').click();
  await card.locator('button[data-action="edit"]').click();
  const titleInput = card.locator('input[name="title"]');
  await card.page().clock.install();
  await titleInput.fill('Half-typed new tit');

  await sitePage.goto(chapterUrl(8));
  // Wait for the real storage write before advancing the library's debounce timer.
  await expect
    .poll(async () => JSON.stringify(await serviceWorker.evaluate(() => chrome.storage.local.get(null))), {
      timeout: 20_000
    })
    .toContain('/test-fiction/8');
  await card.page().clock.runFor(600);

  await expect(card).toHaveClass(/\bediting\b/);
  await expect(titleInput).toHaveValue('Half-typed new tit');

  await card.locator('button[data-action="cancel"]').click();
  await expect(card.locator('.chapter-pill')).toHaveText(/Chapter 8/);
});

test('sorting preserves a draft and clearing search restores the full library', async ({ context, extensionId }) => {
  const page = await openLibrary({ context, extensionId });
  await page.evaluate(async () => {
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      await chrome.runtime.sendMessage({
        type: 'novel-tracker:library-upsert',
        payload: { title, sourceSite: 'example.org', lastReadChapterUrl: 'https://example.org/' + title }
      });
    }
  });
  const titles = page.locator('#library .card h2');
  await expect(titles).toHaveCount(3);
  const card = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Alpha' }) });
  await card.locator('.card-toggle').click();
  await card.locator('[data-action="edit"]').click();
  const input = card.locator('input[name="title"]');
  await input.fill('Draft title');
  await page.locator('#sort').selectOption('title');
  await expect(titles).toHaveText(['Alpha', 'Beta', 'Gamma']);
  await expect(input).toHaveValue('Draft title');
  const search = page.locator('#search');
  await search.fill('Beta');
  await expect(titles).toHaveText(['Beta']);
  await page.evaluate(() => chrome.runtime.sendMessage({
    type: 'novel-tracker:library-upsert',
    payload: { title: 'Beta extra', sourceSite: 'another.test', lastReadChapterUrl: 'https://another.test/book' }
  }));
  await expect(titles).toHaveText(['Beta', 'Beta extra']);
  await search.fill('no such book');
  await expect(titles).toHaveCount(0);
  await search.clear();
  await expect(titles).toHaveText(['Alpha', 'Beta', 'Beta extra', 'Gamma']);
  await expect(input).toHaveValue('Draft title');
  await card.locator('[data-action="cancel"]').click();
  await expect(input).toHaveCount(0);
});

test('editing notes preserves the draft across search and a newer chapter on save', async ({ context, extensionId, serviceWorker }) => {
  const { sitePage, optionsPage, card } = await trackAtChapter7({ context, extensionId, serviceWorker });
  await card.locator('.card-toggle').click();
  await card.locator('[data-action="edit"]').click();
  const notes = card.getByLabel('Notes', { exact: true });
  await notes.fill('Only notes changed');
  await optionsPage.locator('#search').fill('No such work');
  await expect(card).toHaveCount(0);
  await optionsPage.locator('#search').clear();
  await expect(notes).toHaveValue('Only notes changed');
  await sitePage.goto(chapterUrl(8));
  await expect.poll(() => serviceWorker.evaluate(async () =>
    JSON.stringify(await chrome.storage.local.get(null)))).toContain('/test-fiction/8');
  await card.locator('button[type=submit]').click();
  await expect(card.locator('.chapter-pill')).toHaveText(/Chapter 8/);
  await expect(card.locator('details.history summary')).toContainText('History (2)');
  await card.locator('[data-action="edit"]').click();
  await expect(notes).toHaveValue('Only notes changed');
});
