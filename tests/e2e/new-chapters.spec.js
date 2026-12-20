import { test, expect, extensionUrl } from './fixtures/extension.js';

const WORK = 'https://archiveofourown.org/works/10057010';
const chapter = (id) => `${WORK}/chapters/${id}`;

test('the library shows new chapters, and turning checks off forgets them', async ({ context, extensionId, serviceWorker }) => {
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, 'options.html'));

  const novel = await page.evaluate(async (url) => chrome.runtime.sendMessage({
    type: 'novel-tracker:library-upsert',
    payload: { title: 'All the Young Dudes', sourceSite: 'archiveofourown.org', novelHomeUrl: url.home, lastReadChapterUrl: url.read, lastReadChapterLabel: 'Chapter 1' }
  }), { home: WORK, read: chapter(22409387) });
  await page.evaluate(async () => chrome.runtime.sendMessage({
    type: 'novel-tracker:library-upsert',
    payload: { title: 'Caught Up', sourceSite: 'example.com', lastReadChapterUrl: 'https://example.com/caught-up/1', lastReadChapterLabel: 'Chapter 1' }
  }));

  // Checked just now, so the background has nothing due and makes no request.
  await page.evaluate(async ({ id, recent }) => chrome.storage.local.set({
    'novel-tracker:new-chapters': { novels: { [id]: {
      checkedAt: Date.now(), keys: recent.map(item => item.key), recent, latest: recent.at(-1)
    } }, hosts: {} }
  }), {
    id: novel.id,
    recent: ['22409387', '22422629', '22443824'].map((key, index) => ({
      key, url: chapter(key), label: 'Chapter ' + (index + 1), publishedAt: ''
    }))
  });

  const pill = page.locator('.card', { hasText: 'All the Young Dudes' }).locator('.new-chapters-pill');
  await expect(pill).toHaveText('2 new');
  await expect(pill).toHaveAttribute('href', chapter(22422629));
  const badge = () => serviceWorker.evaluate(() => chrome.action.getBadgeText({}));
  await expect.poll(badge).toBe('1');

  await page.locator('#sort').selectOption('new');
  await expect(page.locator('.card h2').first()).toHaveText('All the Young Dudes');

  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(pill).toBeInViewport({ ratio: 1 });
    const first = page.locator('.card').first();
    await expect(first.locator('.chapter-pill-text')).toBeVisible();
    await expect(pill).toHaveAttribute('data-badge', '2 new');
    const caret = await first.locator('.card-toggle').boundingBox();
    const arrow = await first.locator('[data-action="open"]').boundingBox();
    expect(caret.x).toBeCloseTo(arrow.x, 0);
    expect(caret.y + caret.height).toBeLessThanOrEqual(arrow.y);
    expect(arrow.width).toBeGreaterThanOrEqual(44);
    await expect(first.locator('[data-action="edit"]')).toBeHidden();
    const cover = await first.locator('.cover').boundingBox();
    const badgeBox = await pill.boundingBox();
    expect(badgeBox.x + badgeBox.width / 2).toBeCloseTo(cover.x + cover.width / 2, 0);
    expect(badgeBox.y).toBeLessThan(cover.y + cover.height);
    expect(badgeBox.y + badgeBox.height).toBeGreaterThan(cover.y + cover.height);
    await first.locator('.card-toggle').click();
    await expect(pill.locator('span')).toBeVisible();
    const arrowColor = await first.locator('[data-action="open"]').evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(pill).toHaveCSS('background-color', arrowColor);
    await first.locator('.card-toggle').click();
  }

  await page.setViewportSize({ width: 375, height: 420 });
  await page.locator('#settings-menu summary').click();
  await page.locator('#count-when-mostly-read').scrollIntoViewIfNeeded();
  await expect(page.locator('#count-when-mostly-read')).toBeInViewport();
  const catalog = page.locator('#chapter-catalog');
  await expect(catalog).not.toBeChecked();
  await catalog.check();
  await expect.poll(() => page.evaluate(async () => (await chrome.storage.local.get('novel-tracker:new-chapter-settings'))['novel-tracker:new-chapter-settings']?.catalog)).toBe(true);
  await page.locator('#check-new-chapters').uncheck();
  await expect(catalog).toBeDisabled();
  await expect(page.locator('#notify-new-chapters')).toBeDisabled();
  await expect(pill).toHaveCount(0);
  await expect.poll(badge).toBe('');
  const stored = await page.evaluate(() => chrome.storage.local.get('novel-tracker:new-chapters'));
  expect(stored['novel-tracker:new-chapters']).toBeUndefined();
});

test('chapter badges match the resume arrow and retain text contrast in both modes', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, 'options.html'));
  await page.locator('#settings-menu summary').click();
  await page.locator('#appearance-open').click();
  const preview = page.locator('.appearance-preview');
  const badge = preview.locator('.new-chapters-pill');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    const colors = new Set();
    for (const accent of ['copper', 'jade', 'indigo', 'plum', '#00ff00', '#ff00ff']) {
      if (accent.startsWith('#')) await page.locator('#custom-hex').fill(accent);
      else await page.locator(`[data-accent-choice="${accent}"]`).click();
      const { background, contrast } = await badge.evaluate(el => {
        const style = getComputedStyle(el);
        // Resolve relative CSS colors into sRGB before computing luminance.
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const luminance = color => {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte =>
            byte <= 10 ? byte / 3294.6 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const a = luminance(style.backgroundColor);
        const b = luminance(style.color);
        return { background: style.backgroundColor, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
      });
      await expect(preview.locator('[data-action="open"]')).toHaveCSS('background-color', background);
      expect(contrast, colorScheme + ' ' + accent).toBeGreaterThanOrEqual(4.5);
      colors.add(background);
    }
    expect(colors.size).toBe(6);
  }
});
