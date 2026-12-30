import { expect, extensionUrl, stubActiveTab } from './extension.js';
import { CHAPTER_URL, mockChapter } from './chapter.js';

export async function openPopup({ context, extensionId, serviceWorker }, url) {
  const popup = await context.newPage();
  await stubActiveTab(popup, serviceWorker, url);
  await popup.goto(extensionUrl(extensionId, 'popup.html'));
  return popup;
}

// Only the active tab lookup is stubbed. The parser, popup, worker and storage are real.
export async function saveChapterViaPopup(device, options) {
  const chapter = await mockChapter(device.context, options);
  let popup;
  try {
    popup = await openPopup(device, CHAPTER_URL);
    await expect(popup.locator('#title')).toHaveValue('Test Fiction');
    await expect(popup.locator('#chapter-label')).toHaveValue(/Chapter 7/i);
    await popup.locator('#save-button').click();
    await expect(popup.locator('#status-message')).toContainText(/Added to your library|Bookmark updated/i);
  } finally {
    await Promise.all([popup?.close(), chapter.close()]);
  }
}
