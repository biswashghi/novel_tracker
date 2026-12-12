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
  await webnovelCard.getByRole('button', { name: 'Edit' }).click();
  await webnovelCard.locator('select[name="aliasOf"]').selectOption({ label: 'Shadow Slave (novelbin.com)' });
  await webnovelCard.getByRole('button', { name: 'Save changes' }).click();

  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.also-on')).toContainText('webnovel.com · Chapter 118');

  await cards.locator('.also-on-unlink').click();
  await expect(cards).toHaveCount(2);
});
