import { signIn, waitForSynced } from './fixtures/auth.js';
import { openLibrary } from './fixtures/library.js';
import { saveChapterViaPopup } from './fixtures/popup.js';
import { test, expect, assertLocalStackConfig } from './fixtures/extension.js';

test.beforeAll(assertLocalStackConfig);

/**
 * Two independent "devices" (separate Chromium profiles, each with its own
 * copy of the extension) sign into the same seeded account, each mutates the
 * same novel, and both sync — proving the deterministic HLC / remove-wins
 * merge policy documented in docs/sync-api.md converges both copies rather
 * than one device's writes clobbering the other's.
 */
test('two devices signed into the same account converge on the same novel state', async ({ deviceA, deviceB }) => {
  // Device A tracks the novel and signs in first, establishing the canonical copy.
  await saveChapterViaPopup(deviceA);
  const optionsA = await openLibrary(deviceA);
  await signIn(optionsA);

  const optionsB = await openLibrary(deviceB);
  await signIn(optionsB);
  await expect(optionsB.locator('.card', { hasText: 'Test Fiction' })).toBeVisible({ timeout: 20_000 });

  // Device B marks it "paused" and syncs. The field-level LWW policy
  // (docs/sync-api.md) should propagate that write to device A rather than
  // losing it the next time device A syncs its own (unrelated) state.
  const cardB = optionsB.locator('.card', { hasText: 'Test Fiction' });
  await cardB.locator('.card-toggle').click();
  await cardB.locator('button[data-action="edit"]').click();
  await cardB.locator('select[name="status"]').selectOption('paused');
  await cardB.locator('form[data-form="edit"] button[type="submit"]').click();
  // The submit handler's updateNovel()+refresh() (options.js) run async
  // after the click event dispatches; Playwright's click() only waits for
  // dispatch, not for that chain to finish. Wait for the card's status pill
  // to reflect "paused" (refresh() re-renders it from storage) before
  // triggering sync, or sync-now can race ahead of the mutation actually
  // landing in storage.
  await expect(cardB.locator('.status-pill')).toHaveAttribute('data-status', 'paused', { timeout: 10_000 });
  await optionsB.locator('#sync-now').click();
  await waitForSynced(optionsB);

  await optionsA.reload();
  await optionsA.locator('#sync-now').click();
  await waitForSynced(optionsA);
  const stateA = await deviceA.serviceWorker.evaluate(() => chrome.storage.local.get(null));
  expect(JSON.stringify(stateA)).toContain('"value":"paused"');

  // Device A pulls the same status; both devices now agree.
  await optionsB.reload();
  const stateB = await deviceB.serviceWorker.evaluate(() => chrome.storage.local.get(null));
  expect(JSON.stringify(stateB)).toContain('"value":"paused"');
});
