import { expect } from '@playwright/test';

export const credentials = { username: 'e2e-tester', password: 'novel-tracker-e2e-password' };

export async function loginForm(page, user = credentials) {
  await page.locator('#username').fill(user.username);
  await page.locator('#password').fill(user.password);
  await page.locator('#kc-login').click();
}

export async function waitForSynced(library) {
  await expect(library.locator('#sync-detail')).toContainText(/synced/i, { timeout: 20_000 });
}

export async function signIn(library, user) {
  const [login] = await Promise.all([
    library.context().waitForEvent('page', { timeout: 20_000 }),
    library.locator('.sign-in-button').first().click()
  ]);
  await loginForm(login, user);
  await waitForSynced(library);
}
