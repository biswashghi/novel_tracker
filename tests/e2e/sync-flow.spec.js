import { signIn } from './fixtures/auth.js';
import { openLibrary } from './fixtures/library.js';
import { saveChapterViaPopup } from './fixtures/popup.js';
import { test, expect, assertLocalStackConfig } from './fixtures/extension.js';

test.beforeAll(assertLocalStackConfig);

test('signing in against the local stack syncs a tracked novel to the API', async ({
  context,
  extensionId,
  serviceWorker
}) => {
  await saveChapterViaPopup({ context, extensionId, serviceWorker });

  // Keep automatic checks off until the authenticated lookup below. No
  // synthetic novel should generate a request to a real reader site.
  await serviceWorker.evaluate(async () => {
    await chrome.storage.local.set({ 'novel-tracker:new-chapter-settings': { enabled: false } });
    const original = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (url, init) => {
      if (new URL(url).hostname.endsWith('royalroad.com')) return new Response('', { status: 404 });
      const response = await original(url, init);
      if (new URL(url).pathname === '/v1/chapters/lookup') {
        const headers = new Headers(init.headers);
        globalThis.catalogRequest = {
          body: JSON.parse(init.body), status: response.status,
          api: headers.get('x-novel-tracker-api-version'),
          platform: headers.get('x-novel-tracker-client-platform'),
          version: headers.get('x-novel-tracker-client-version')
        };
      }
      return response;
    };
  });
  const optionsPage = await openLibrary({ context, extensionId });
  await signIn(optionsPage);

  // options.js shows the ID token's display name (`E2E Tester`), not the
  // Keycloak username (`e2e-tester`) — see options.js's `account.name || account.email` fallback.
  await expect(optionsPage.locator('#account-title')).toContainText('E2E Tester', { timeout: 20_000 });

  // Confirm the mutation actually reached the local API, not just local
  // storage: a fully synced state has no pending mutations left to push.
  await expect
    .poll(async () => {
      const stored = await serviceWorker.evaluate(() => chrome.storage.local.get('novel-tracker:library'));
      return stored['novel-tracker:library']?.pendingMutations?.length ?? -1;
    }, { timeout: 20_000 })
    .toBe(0);

  await optionsPage.locator('#settings-open').click();
  await optionsPage.locator('#check-new-chapters').check();
  await expect.poll(() => serviceWorker.evaluate(async () => {
    const cache = (await chrome.storage.local.get('novel-tracker:new-chapters'))['novel-tracker:new-chapters'];
    return Object.keys(cache?.novels || {}).length;
  })).toBeGreaterThan(0);
  expect(await serviceWorker.evaluate(() => globalThis.catalogRequest)).toBeUndefined();
  await optionsPage.locator('#chapter-catalog').check();
  await expect.poll(() => serviceWorker.evaluate(async () =>
    (await chrome.storage.local.get('novel-tracker:new-chapter-settings'))['novel-tracker:new-chapter-settings'].catalog
  )).toBe(true);
  await serviceWorker.evaluate(() => chrome.storage.local.remove('novel-tracker:new-chapters'));
  await optionsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'novel-tracker:check-new-chapters' }));
  await expect.poll(() => serviceWorker.evaluate(() => globalThis.catalogRequest)).toMatchObject({
    status: 200, api: '1', platform: 'chrome', version: await serviceWorker.evaluate(() => chrome.runtime.getManifest().version),
    body: { works: expect.arrayContaining([{ site: 'royalroad', id: '12345' }]) }
  });
});
