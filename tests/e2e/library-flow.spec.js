import { test, expect, extensionUrl, mockSitePage, stubActiveTab } from './fixtures/extension.js';
import { readFile } from 'node:fs/promises';

const CHAPTER_URL = 'https://www.royalroad.com/fiction/12345/test-fiction/7';
const CHAPTER_HTML = `
  <!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>Chapter 7: The New Gateway</title>
      <meta property="og:title" content="Test Fiction" />
      <meta property="og:image" content="https://example.com/cover.jpg" />
      <link rel="canonical" href="https://www.royalroad.com/fiction/12345/test-fiction" />
    </head>
    <body>
      <h1 class="fic-title">Test Fiction</h1>
      <h1 class="chapter-title">Chapter 7: The New Gateway</h1>
      <div class="chapter-content"><p>Story content.</p></div>
    </body>
  </html>
`;

/**
 * Saves the current chapter through the *real* popup page: real
 * `chrome.scripting.executeScript` running the real site parser against the
 * routed chapter page, real `chrome.runtime` messaging to the real
 * background service worker, real `chrome.storage.local` write. Only the
 * "what tab is active" lookup is stubbed — see fixtures/extension.js.
 */
async function saveChapterViaPopup({ context, extensionId, serviceWorker }) {
  const sitePage = await context.newPage();
  await mockSitePage(context, CHAPTER_URL, CHAPTER_HTML);
  await sitePage.goto(CHAPTER_URL);

  const popupPage = await context.newPage();
  await stubActiveTab(popupPage, serviceWorker, CHAPTER_URL);
  await popupPage.goto(extensionUrl(extensionId, 'popup.html'));

  await expect(popupPage.locator('#title')).toHaveValue('Test Fiction', { timeout: 15_000 });
  await expect(popupPage.locator('#chapter-label')).toHaveValue(/Chapter 7/i);
  await popupPage.locator('#save-button').click();
  await expect(popupPage.locator('#status-message')).toContainText(/Added to your library|Bookmark updated/i);

  await popupPage.close();
  await sitePage.close();
}

test('library page lists, edits, and deletes a saved novel', async ({ context, extensionId, serviceWorker }) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  const optionsPage = await context.newPage();
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));

  const card = optionsPage.locator('.card', { hasText: 'Test Fiction' });
  await expect(card).toBeVisible({ timeout: 15_000 });

  // The card leads with status, source and a relative time; the chapter URL
  // is the Continue button's tooltip rather than a line of text.
  await expect(card.locator('.status-pill')).toHaveText('Reading');
  await expect(card.locator('.status-pill')).toHaveAttribute('data-status', 'active');
  await expect(card.locator('.meta-updated')).toHaveText(/^Updated (just now|\d+m ago)$/);
  await expect(card.locator('button[data-action="open"]')).toHaveText('Continue');
  await expect(card.locator('button[data-action="open"]')).toHaveAttribute('title', CHAPTER_URL);
  await expect(card.locator('button[data-action="edit"]')).toHaveAttribute('aria-label', 'Edit');
  // One set of status names everywhere: the pill, the edit form and the filter.
  await expect(card.locator('.edit-grid')).toHaveCount(0);
  await expect(optionsPage.locator('#status-filter option[value="active"]')).toHaveText('Reading');
  // Sign-in buttons keep a name when their visible label is hidden.
  await optionsPage.setViewportSize({ width: 600, height: 800 });
  // They render once the platform check resolves; the local stack has one provider, production two.
  await expect(optionsPage.locator('.sign-in-button').first()).toBeVisible();
  for (const button of await optionsPage.locator('.sign-in-button').all()) {
    await expect(button).toHaveAttribute('aria-label', /^Sign in/);
  }
  await optionsPage.setViewportSize({ width: 1280, height: 800 });

  // Edit: rename the novel and confirm the change persists after re-render.
  await card.locator('.card-toggle').click();
  await card.locator('button[data-action="edit"]').click();
  await expect(card.locator('select[name="status"] option[value="active"]')).toHaveText('Reading');
  const titleInput = card.locator('input[name="title"]');
  await titleInput.fill('Test Fiction (renamed)');
  await card.locator('form[data-form="edit"]').locator('button[type="submit"]').click();

  const renamedCard = optionsPage.locator('.card', { hasText: 'Test Fiction (renamed)' });
  await expect(renamedCard).toBeVisible();

  // Delete: the card disappears at once, with no confirm() dialog.
  await renamedCard.locator('button[data-action="delete"]').click();
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toHaveCount(0);

  // Undo from the toast brings it straight back.
  await optionsPage.locator('#toast').getByRole('button', { name: 'Undo' }).click();
  await expect(renamedCard).toBeVisible();
  await expect(optionsPage.locator('#toast')).toBeHidden();

  // Delete again and restore from Recently deleted instead.
  await renamedCard.locator('.card-toggle').click();
  await renamedCard.locator('button[data-action="delete"]').click();
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toHaveCount(0);
  const trash = optionsPage.locator('#trash');
  await trash.locator('summary').click();
  const trashItem = trash.locator('.trash-item', { hasText: 'Test Fiction (renamed)' });
  await expect(trashItem).toBeVisible();
  await trashItem.locator('button[data-action="restore"]').click();
  await expect(renamedCard).toBeVisible();
  await expect(trash).toBeHidden();
});

test('export downloads a JSON backup and import restores it', async ({ context, extensionId, serviceWorker }) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  const optionsPage = await context.newPage();
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toBeVisible({ timeout: 15_000 });

  await optionsPage.locator('#settings-open').click();
  const [download] = await Promise.all([
    optionsPage.waitForEvent('download'),
    optionsPage.locator('#export-json').click()
  ]);
  const backupPath = await download.path();
  expect(backupPath).toBeTruthy();

  // Wipe local storage the way a fresh profile would start, then import the backup back in.
  await serviceWorker.evaluate(() => chrome.storage.local.clear());
  await optionsPage.reload();
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toHaveCount(0);

  await optionsPage.setInputFiles('#import-file', backupPath);
  await expect(optionsPage.locator('#library-page')).toBeVisible();
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toBeVisible({ timeout: 15_000 });
});

test('the save shortcut and context menu save the tab without opening the popup', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  const sitePage = await context.newPage();
  await mockSitePage(context, CHAPTER_URL, CHAPTER_HTML);
  await sitePage.goto(CHAPTER_URL);

  // The menu item is registered for page right-clicks. chrome.contextMenus
  // has no getter; update() with no changes fails only for a missing id, so
  // it checks without touching the item. The background creates it
  // asynchronously after install, so poll.
  await expect
    .poll(
      () =>
        serviceWorker.evaluate(
          () =>
            new Promise((resolve) => {
              chrome.contextMenus.update('novel-tracker:save-chapter', {}, () =>
                resolve(chrome.runtime.lastError?.message || 'registered')
              );
            })
        ),
      { timeout: 10_000 }
    )
    .toBe('registered');

  const commands = await serviceWorker.evaluate(() => chrome.commands.getAll());
  expect(commands.find((command) => command.name === 'save-chapter')?.description).toBeTruthy();

  const saved = await serviceWorker.evaluate(async (url) => {
    const [tab] = (await chrome.tabs.query({})).filter((candidate) => candidate.url === url);
    const result = await globalThis.novelTrackerSaveChapterFromTab(tab);
    return { title: result?.title, badge: await chrome.action.getBadgeText({ tabId: tab.id }) };
  }, CHAPTER_URL);
  expect(saved).toEqual({ title: 'Test Fiction', badge: '✓' });

  const optionsPage = await context.newPage();
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toBeVisible({ timeout: 15_000 });
});

test('CSV export downloads one spreadsheet row per novel', async ({ context, extensionId, serviceWorker }) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  const optionsPage = await context.newPage();
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));
  await expect(optionsPage.locator('.card', { hasText: 'Test Fiction' })).toBeVisible({ timeout: 15_000 });

  await optionsPage.locator('#settings-open').click();
  const [download] = await Promise.all([
    optionsPage.waitForEvent('download'),
    optionsPage.locator('#export-csv').click()
  ]);
  expect(download.suggestedFilename()).toMatch(/^novel-tracker-library-\d{4}-\d{2}-\d{2}\.csv$/);

  const csv = (await readFile(await download.path(), 'utf8')).replace(/^\uFEFF/, '');
  const [header, row, trailing] = csv.split('\r\n');
  expect(header).toBe('Title,Source,Novel page,Chapter,Chapter URL,Status,Rating,Tags,Notes,Chapters read,Last read');
  expect(row).toContain('Test Fiction');
  expect(row).toContain(CHAPTER_URL);
  expect(trailing).toBe('');
});

test('saving on a followed site says that it is tracked automatically', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  const sitePage = await context.newPage();
  await mockSitePage(context, CHAPTER_URL, CHAPTER_HTML);
  await sitePage.goto(CHAPTER_URL);

  async function saveFromPopup() {
    const popupPage = await context.newPage();
    await stubActiveTab(popupPage, serviceWorker, CHAPTER_URL);
    await popupPage.goto(extensionUrl(extensionId, 'popup.html'));
    await expect(popupPage.locator('#title')).toHaveValue('Test Fiction');
    await popupPage.locator('#save-button').click();
    const status = popupPage.locator('#status-message');
    await expect(status).toContainText(/Added to your library|Bookmark updated/);
    return { popupPage, status };
  }

  const first = await saveFromPopup();
  await expect(first.popupPage.locator('#save-button')).toHaveText('Saved · Auto-tracked');
  await expect(first.popupPage.locator('#tracking-tag')).toHaveText('Auto');
  await expect(first.status).toHaveText('Added to your library.');
  await first.popupPage.close();

  const second = await saveFromPopup();
  await expect(second.status).toHaveText('Bookmark updated.');
});

test('popup lists recently read novels and reopens their chapter', async ({ context, extensionId, serviceWorker }) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  // Opened directly, the popup's "active tab" is itself — not a readable page —
  // which is exactly when the jump-back-in list matters most.
  const popupPage = await context.newPage();
  await popupPage.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(popupPage.locator('#site-pill')).toHaveText(/No novel page/);
  await expect(popupPage.locator('#continue-reading')).toHaveAttribute('open', '');
  await expect(popupPage.locator('#title')).toBeHidden();

  const item = popupPage.locator('#continue-list .continue-item', { hasText: 'Test Fiction' });
  await expect(item).toBeVisible();
  await expect(item).toContainText(/Chapter 7/);

  // tabs.create can start a live request before Playwright attaches to the
  // new tab. Open the requested URL through the routed page instead.
  await popupPage.evaluate(() => {
    chrome.tabs.create = async ({ url }) => window.open(url, '_blank', 'noopener');
    // The stub resolves immediately. Record the close request so the popup
    // can't disappear while Playwright is still dispatching the click.
    window.close = () => { window.closeRequested = true; };
  });
  const [chapterTab] = await Promise.all([context.waitForEvent('page'), item.click()]);
  await expect.poll(() => popupPage.evaluate(() => window.closeRequested)).toBe(true);
  await popupPage.close();
  await expect(chapterTab).toHaveURL(CHAPTER_URL);
  await expect(chapterTab.locator('.chapter-title')).toHaveText('Chapter 7: The New Gateway');

  // On the novel's own chapter the list leaves it out: you are already there.
  const onChapter = await context.newPage();
  await stubActiveTab(onChapter, serviceWorker, CHAPTER_URL);
  await onChapter.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(onChapter.locator('#status-message')).toContainText(/Already tracking/);
  await expect(onChapter.locator('#continue-reading')).toBeHidden();
});

test('popup keeps Save within the first screenful and shows a hidden invalid field', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  const sitePage = await context.newPage();
  await mockSitePage(context, CHAPTER_URL, CHAPTER_HTML);
  await sitePage.goto(CHAPTER_URL);

  const popupPage = await context.newPage();
  await popupPage.setViewportSize({ width: 390, height: 600 });
  await stubActiveTab(popupPage, serviceWorker, CHAPTER_URL);
  await popupPage.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(popupPage.locator('#title')).toHaveValue('Test Fiction');

  // Safari's half-height sheet on iPhone shows roughly the popup's top
  // 390px; Save has to be inside that without scrolling.
  const save = await popupPage.locator('#save-button').boundingBox();
  expect(save.y + save.height).toBeLessThanOrEqual(390);

  // The page link is filled in for the reader and folded under More details.
  const details = popupPage.locator('.more-details');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.locator('#chapter-url')).toHaveValue(CHAPTER_URL);

  // If it is ever invalid, saving opens the section so the browser can
  // point at the field instead of failing silently.
  await popupPage.bringToFront();
  await popupPage.locator('#chapter-url').evaluate((input) => { input.value = 'not a url'; });
  await popupPage.locator('#save-button').click();
  await expect(details).toHaveAttribute('open', '');
  await expect.poll(() => popupPage.evaluate(() => document.activeElement?.id)).toBe('chapter-url');
  await expect(popupPage.locator('#status-message')).not.toContainText(/Added to your library/);
});

test('popup stays within Chrome\'s 600px popup height with a full Continue reading list', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  const others = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, index) => ({
    title,
    sourceSite: 'example.com',
    novelHomeUrl: `https://example.com/${title.toLowerCase()}`,
    lastReadChapterUrl: `https://example.com/${title.toLowerCase()}/chapter-${index + 2}`,
    lastReadChapterLabel: `Chapter ${index + 2}`,
    status: 'active',
    updatedAt: new Date(Date.now() - index * 3600_000).toISOString()
  }));
  const seeder = await context.newPage();
  await seeder.goto(extensionUrl(extensionId, 'options.html'));
  await seeder.evaluate(
    (text) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-import', payload: { text } }),
    JSON.stringify({ version: 1, novels: others })
  );
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  const contentHeight = (page) => page.evaluate(() => document.documentElement.scrollHeight);

  // Not a readable page: the form collapses and the list is open.
  const idle = await context.newPage();
  await idle.setViewportSize({ width: 390, height: 600 });
  await idle.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(idle.locator('#continue-list .continue-item')).toHaveCount(3);
  expect(await contentHeight(idle)).toBeLessThanOrEqual(600);

  // On a chapter: the full form, with the list folded to one line.
  const sitePage = await context.newPage();
  await sitePage.goto(CHAPTER_URL);
  const onChapter = await context.newPage();
  await onChapter.setViewportSize({ width: 390, height: 600 });
  await stubActiveTab(onChapter, serviceWorker, CHAPTER_URL);
  await onChapter.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(onChapter.locator('#status-message')).toContainText(/Already tracking/);
  const list = onChapter.locator('#continue-reading');
  await expect(list).toBeVisible();
  await expect(list).not.toHaveAttribute('open', '');
  await expect(list.locator('#continue-count')).toHaveText('3');
  expect(await contentHeight(onChapter)).toBeLessThanOrEqual(600);
});

test('reading activity heatmap counts the chapters read today', async ({ context, extensionId, serviceWorker }) => {
  const optionsPage = await context.newPage();
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));
  // Nothing read yet: the panel stays out of the way.
  await expect(optionsPage.locator('#reading-activity')).toBeHidden();

  await saveChapterViaPopup({ context, extensionId, serviceWorker });
  await optionsPage.reload();

  const activity = optionsPage.locator('#reading-activity');
  await expect(activity).toBeVisible({ timeout: 15_000 });
  await expect(activity.locator('#activity-summary')).toHaveText('1 chapter on 1 day in the last year');
  const today = activity.locator('.activity-cell[data-level="4"]');
  await expect(today).toHaveCount(1);

  await today.hover();
  await expect(activity.locator('#activity-summary')).toHaveText(/^1 chapter · /);
});

test('on a phone the library leads with the novels and names its backup actions', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  const optionsPage = await context.newPage();
  await optionsPage.setViewportSize({ width: 402, height: 874 });
  await optionsPage.goto(extensionUrl(extensionId, 'options.html'));
  const card = optionsPage.locator('.card', { hasText: 'Test Fiction' });
  await expect(card).toBeVisible();

  // The entrance scales the card. Measure its final edges after it settles.
  await card.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
  });

  // The first novel is on the first screen, and the stats come after the list.
  const cardBox = await card.boundingBox();
  const statsBox = await optionsPage.locator('#stats-bar').boundingBox();
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(874);
  expect(statsBox.y).toBeGreaterThan(cardBox.y);

  expect(cardBox.height).toBeLessThanOrEqual(120);
  const resume = card.getByRole('button', { name: 'Continue reading Test Fiction' });
  await expect(resume.locator('.continue-icon')).toBeVisible();
  await expect(resume).toHaveCSS('width', '44px');
  await expect(resume).toHaveCSS('height', '44px');
  await expect(card.locator('.chapter-pill')).toContainText('Chapter 7');
  // Only the explicit Continue button should open the bookmark.
  const pages = context.pages().length;
  await card.locator('h2').click();
  await card.locator('.cover').click();
  await expect(resume.locator('.continue-label')).toBeHidden();
  expect(context.pages()).toHaveLength(pages);
  const [reader] = await Promise.all([
    context.waitForEvent('page'),
    card.locator('[data-action="open"]').click()
  ]);
  await expect(reader).toHaveURL(CHAPTER_URL);
  await reader.close();
  const details = card.getByRole('button', { name: 'Details for Test Fiction' });
  const edit = card.locator('[data-action="edit"]');
  await expect(edit).toBeHidden();
  const caret = await details.boundingBox();
  const resumeBox = await resume.boundingBox();
  const bounds = await card.boundingBox();
  expect(caret.x + caret.width).toBeCloseTo(bounds.x + bounds.width, 0);
  expect(caret.x).toBeCloseTo(resumeBox.x, 0);
  expect(caret.y + caret.height).toBeLessThanOrEqual(resumeBox.y);
  await expect(details.locator('use')).toHaveAttribute('href', '#i-caret');
  await details.click();
  expect((await details.boundingBox()).x).toBeCloseTo(caret.x, 0);
  await expect(edit).toBeVisible();
  await expect(resume.locator('.continue-icon')).toBeVisible();
  await expect(resume.locator('.continue-label')).toBeHidden();
  await optionsPage.locator('#sort').selectOption('title');
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await edit.click();
  await expect(card.locator('.edit-grid')).toBeVisible();
  await card.locator('[data-action="cancel"]').click();
  await details.click();
  await expect(edit).toBeHidden();

  // The top bar has no room for the account pill; its state shows under the heading.
  await expect(optionsPage.locator('.account-summary')).toBeHidden();
  await expect(optionsPage.locator('#sync-line')).toBeVisible();
  await expect(optionsPage.locator('#sync-line-text')).toHaveText('On this device · No account needed');

  // Settings is a page of its own, and Back returns to the library.
  await optionsPage.locator('#settings-open').click();
  await expect(optionsPage.locator('#library-page')).toBeHidden();
  await expect(optionsPage.locator('#account-details')).toBeHidden();
  const [download] = await Promise.all([optionsPage.waitForEvent('download'), optionsPage.locator('#export-json').click()]);
  expect(download.suggestedFilename()).toMatch(/^novel-tracker-backup-/);
  expect(await optionsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await optionsPage.goBack();
  await expect(optionsPage.locator('#settings-page')).toBeHidden();
  await expect(card).toBeVisible();
});

test('visible books can fill missing artwork from a public novel page without moving the bookmark', async ({ context, extensionId }) => {
  const page = await context.newPage();
  const home = 'https://readnovelfull.com/second-world.html';
  const chapter = 'https://readnovelfull.com/second-world/chapter-1.html';
  const requests = [];
  const unrelated = [];
  await page.route("https://readnovelfull.com/unrelated*", route => {
    unrelated.push(route.request().url());
    return route.abort();
  });
  await page.route(home, async route => {
    requests.push(await route.request().allHeaders());
    await route.fulfill({ contentType: 'text/html', body: `
      <meta property="og:image" content="/favicon.png">
      <img src="https://readnovelfull.com/unrelated.png">
      <iframe src="https://readnovelfull.com/unrelated.html"></iframe>
      <div class="book"><img data-src="/second-world.webp"></div>
      <script>document.title = 'Untrusted'</script>` });
  });
  await page.route('https://readnovelfull.com/second-world.webp', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="58"></svg>'
  }));
  await page.goto(extensionUrl(extensionId, 'options.html'));
  await page.evaluate(({ home, chapter }) => chrome.runtime.sendMessage({
    type: 'novel-tracker:library-upsert',
    payload: { title: 'Second World', sourceSite: 'readnovelfull.com', novelHomeUrl: home, lastReadChapterUrl: chapter, lastReadChapterLabel: 'Chapter 1' }
  }), { home, chapter });
  const card = page.locator('.card', { hasText: 'Second World' });
  await expect(card.locator('.cover img')).toHaveAttribute('src', 'https://readnovelfull.com/second-world.webp');
  await page.locator('#sort').selectOption('title');
  await expect(card.locator('.cover img')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].cookie).toBeUndefined();
  expect(unrelated).toEqual([]);
  expect(await page.title()).not.toBe("Untrusted");
  await expect(card.locator('[data-action="open"]')).toHaveAttribute('title', chapter);
  await page.locator('#settings-open').click();
  await page.locator('#find-covers').uncheck();
  await expect(card.locator('.cover')).toHaveText('SW');
  await page.reload();
  await expect(card.locator('.cover')).toHaveText('SW');
  expect(requests).toHaveLength(1);
});

test('appearance is available signed out, previews locally, and persists across the library and popup', async ({ context, extensionId, serviceWorker }) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });
  const page = await context.newPage();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(extensionUrl(extensionId, 'options.html'));
  const editor = page.locator('#appearance-dialog');
  const resume = page.locator('#library [data-action="open"]');
  const openEditor = async () => {
    await page.locator('#settings-open').click();
    await page.locator('#appearance-open').click();
    await expect(editor).toBeVisible();
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  };
  await openEditor();
  const preview = editor.locator('.appearance-preview');
  await expect(preview).toHaveAttribute('inert', '');
  const caret = await preview.locator('.card-toggle').boundingBox();
  const arrow = await preview.locator('[data-action="open"]').boundingBox();
  expect(caret.x).toBeCloseTo(arrow.x, 0);
  expect(caret.y + caret.height).toBeLessThanOrEqual(arrow.y);
  await expect(preview.locator('.new-chapters-pill')).toHaveAttribute('data-badge', '3 new');
  await expect(preview.locator('.cover')).toHaveCSS('width', '52px');
  await editor.getByText('Plum').click();
  await expect(editor).toHaveAttribute('data-accent', 'plum');
  await page.keyboard.press('Escape');
  await expect(resume).toHaveCSS('background-color', 'rgb(173, 71, 46)');
  await openEditor();
  await editor.getByText('Jade').click();
  await editor.locator('#library-layout').selectOption('shelf');
  await expect(preview.locator('.cover')).toHaveCSS('width', '112px');
  await expect(page.locator('#library .cover')).toHaveCSS('width', '52px');
  await editor.locator('#library-type').selectOption('modern');
  await editor.locator('#save-appearance').click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-type', 'modern');
  await expect(page.locator('.library .cover')).toHaveCSS('width', '112px');
  await expect(resume).toHaveCSS('background-color', 'rgb(47, 122, 98)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(resume).toHaveCSS('background-color', 'rgb(111, 204, 169)');
  const popup = await context.newPage();
  await popup.goto(extensionUrl(extensionId, 'popup.html'));
  await expect(popup.locator('html')).toHaveAttribute('data-accent', 'jade');
  await popup.close();
  await openEditor();
  await editor.locator('#custom-hex').fill('#ffffff');
  await editor.locator('#library-layout').selectOption('list');
  await expect(preview.locator('.cover')).toHaveCSS('width', '42px');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(preview.locator('.cover')).toHaveCSS('width', '40px');
  await expect(preview.locator('.continue-label')).toBeVisible();
  await expect(preview.locator('.card-toggle')).toBeHidden();
  await expect(preview.locator('h2')).toHaveCSS('font-size', await page.locator('#library h2').evaluate(el => getComputedStyle(el).fontSize));
  await page.setViewportSize({ width: 320, height: 640 });
  await editor.locator('#save-appearance').click();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom');
  await expect(resume).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('.library .cover')).toHaveCSS('width', '42px');
  await openEditor();
  await editor.locator('#reset-appearance').click();
  await editor.locator('#save-appearance').click();
  await expect(resume).toHaveCSS('background-color', 'rgb(173, 71, 46)');
});

test('Safari popup offers review only for an unconfirmed app sign-in', async ({ context, extensionId, serviceWorker }) => {
  const site = await context.newPage();
  await mockSitePage(context, CHAPTER_URL, CHAPTER_HTML);
  await site.goto(CHAPTER_URL);
  const page = await context.newPage();
  await stubActiveTab(page, serviceWorker, CHAPTER_URL);
  await page.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.getURL = () => 'safari-web-extension://fixture/';
    chrome.runtime.sendMessage = async (message) => {
      if (message.type === 'novel-tracker:account-status') {
        return { account: { sharedPending: location.search === '?pending' } };
      }
      return send(message);
    };
    chrome.runtime.openOptionsPage = () => { document.body.dataset.opened = 'library'; };
  });
  const popup = extensionUrl(extensionId, 'popup.html');
  const prompt = page.locator('#review-sync');
  await page.goto(popup + '?pending');
  await expect(prompt).toBeVisible();
  await expect(page.locator('#title')).toHaveValue('Test Fiction');
  await prompt.click();
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'library');
  await page.goto(popup);
  await expect(page.locator('#title')).toHaveValue('Test Fiction');
  await expect(prompt).toBeHidden();
});
