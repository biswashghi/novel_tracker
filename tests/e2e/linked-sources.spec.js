import { test, expect, extensionUrl } from './fixtures/extension.js';

test('linking a novel shows it on the other card, and unlinking brings it back', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, 'options.html'));
  for (const payload of [
    { title: 'Shadow Slave', sourceSite: 'novelbin.com', novelHomeUrl: 'https://novelbin.com/b/shadow-slave', lastReadChapterUrl: 'https://novelbin.com/b/shadow-slave/chapter-120', lastReadChapterLabel: 'Chapter 120' },
    { title: 'Shadow Slave', sourceSite: 'webnovel.com', novelHomeUrl: 'https://www.webnovel.com/book/2219', lastReadChapterUrl: 'https://www.webnovel.com/book/2219/6001', lastReadChapterLabel: 'Chapter 118' }
  ]) {
    await page.evaluate((novel) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-upsert', payload: novel }), payload);
  }
  const cards = page.locator('.card');
  await expect(cards).toHaveCount(2);

  const webnovelCard = cards.filter({ has: page.locator('.meta-source', { hasText: 'webnovel.com' }) });
  await webnovelCard.locator('.card-toggle').click();
  await webnovelCard.getByRole('button', { name: 'Edit' }).click();
  await webnovelCard.locator('select[name="aliasOf"]').selectOption({ label: 'Shadow Slave (novelbin.com)' });
  await webnovelCard.getByRole('button', { name: 'Save changes' }).click();

  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.also-on')).toContainText('webnovel.com · Chapter 118');

  await cards.locator('.card-toggle').click();
  await cards.locator('.also-on-unlink').click();
  await expect(cards).toHaveCount(2);
});

test('a linked site that publishes first shows on the card, counted once in the badge', async ({ context, extensionId, serviceWorker }) => {
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, 'options.html'));
  const save = (payload) => page.evaluate((novel) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-upsert', payload: novel }), payload);
  const royalRoad = (n) => `https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/${n}/chapter-${n}`;
  const wattpad = (n) => `https://www.wattpad.com/${700000 + n}-mother-of-learning-chapter-${n}`;
  const root = await save({ title: 'Mother of Learning', sourceSite: 'royalroad.com', novelHomeUrl: 'https://www.royalroad.com/fiction/21220/mother-of-learning', lastReadChapterUrl: royalRoad(50), lastReadChapterLabel: 'Chapter 50' });
  const linked = await save({ title: 'Mother of Learning', sourceSite: 'wattpad.com', novelHomeUrl: 'https://www.wattpad.com/story/9000-mother-of-learning', lastReadChapterUrl: wattpad(10), lastReadChapterLabel: 'Chapter 10' });
  await page.evaluate((payload) => chrome.runtime.sendMessage({ type: 'novel-tracker:library-link', payload }), { id: linked.id, aliasOf: root.id });

  const entry = (url, from, to, offset = 0) => {
    const recent = Array.from({ length: to - from + 1 }, (_, i) => ({ key: String(offset + from + i), url: url(from + i), label: `Chapter ${from + i}`, publishedAt: '' }));
    return { checkedAt: Date.now(), keys: recent.map(({ key }) => key), recent, latest: recent.at(-1) };
  };
  await page.evaluate((novels) => chrome.storage.local.set({ 'novel-tracker:new-chapters': { novels, hosts: {} } }), {
    [root.id]: entry(royalRoad, 48, 50),
    [linked.id]: entry(wattpad, 48, 52, 700000)
  });

  const pill = page.locator('.card .new-chapters-pill');
  await expect(pill).toHaveText('Ch. 52 on Wattpad');
  await expect(pill).toHaveAttribute('href', wattpad(51));
  const badge = () => serviceWorker.evaluate(() => chrome.action.getBadgeText({}));
  await expect.poll(badge).toBe('1');
  await save({ ...linked, lastReadChapterUrl: wattpad(52), lastReadChapterLabel: 'Chapter 52' });
  await expect(pill).toHaveCount(0);
  await expect(page.locator('.chapter-pill')).toHaveText('Chapter 52');
  await expect.poll(badge).toBe('');

  // Rebuilding a filtered card must keep Continue on the linked chapter.
  await page.locator('#search').fill('unrelated');
  await expect(page.locator('.card')).toHaveCount(0);
  await page.locator('#search').fill('wattpad');
  const resume = page.locator('.card [data-action="open"]');
  await expect(resume).toHaveAttribute('title', wattpad(52));
  // Chromium may start a new tab's first navigation before routing attaches.
  // The library-flow suite covers tab creation. Verify the linked destination here.
  await page.evaluate(() => {
    window.open = (...args) => { window.continueRequest = args; };
  });
  await resume.click();
  expect(await page.evaluate(() => window.continueRequest)).toEqual([wattpad(52), '_blank', 'noopener,noreferrer']);
});
