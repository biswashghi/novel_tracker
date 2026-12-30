import { expect, extensionUrl } from './extension.js';

export async function openLibrary({ context, extensionId }) {
  const library = await context.newPage();
  await library.goto(extensionUrl(extensionId, 'options.html'));
  return library;
}

export async function expectBadge(worker, text) {
  await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe(text);
}
