import { signIn } from "./fixtures/auth.js";
import { openLibrary } from "./fixtures/library.js";
import { test, expect, assertLocalStackConfig } from "./fixtures/extension.js";
import { api, pairKindle, searchKindle, saveKindleBookmark } from "./fixtures/kindle.js";

test.beforeAll(assertLocalStackConfig);

test("extension and Kindle round-trip status, bookmarks, stale forms, deletion and restore", async ({
  browser, context, extensionId, serviceWorker
}) => {
  await serviceWorker.evaluate(() => chrome.storage.local.set({
    "novel-tracker:new-chapter-settings": { enabled: false }
  }));
  const library = await openLibrary({ context, extensionId });
  await signIn(library);
  const message = async (action, payload) => {
    const result = await library.evaluate((input) => chrome.runtime.sendMessage(input),
      { type: "novel-tracker:" + action, payload });
    expect(result?.error).toBeFalsy();
    return result;
  };
  const title = "Parity " + crypto.randomUUID();
  const home = "https://example.test/" + crypto.randomUUID();
  const book = await message("library-upsert", {
    title, status: "active", sourceSite: "example.test", novelHomeUrl: home,
    lastReadChapterUrl: home + "/1", lastReadChapterLabel: "Chapter 1"
  });
  const phone = await browser.newPage();
  const kindle = await browser.newPage({ javaScriptEnabled: false });
  const detail = api + "/kindle?book=" + encodeURIComponent(book.id);
  try {
    await message("sync-now");
    await pairKindle(kindle, phone);
    await searchKindle(kindle, title, home + "/1");
    await kindle.getByLabel("Reading status").selectOption("paused");
    await kindle.getByText("Save status").click();
    await expect(kindle.getByText("Saved to your library.")).toBeVisible();
    await message("sync-now");
    const card = library.locator("#library .card").filter({ hasText: title });
    await expect(card.locator(".status-pill")).toHaveText("Paused");
    await message("library-update", {
      id: book.id, patch: { lastReadChapterUrl: home + "/2", lastReadChapterLabel: "Chapter 2" }
    });
    await message("sync-now");
    await kindle.getByText("Save bookmark").click();
    await expect(kindle.getByText(/Could not save this edit/)).toBeVisible();
    await kindle.goto(detail);
    await expect(kindle.getByText("Open saved page")).toHaveAttribute("href", home + "/2");
    await saveKindleBookmark(kindle, "Chapter 3", home + "/3");
    await message("sync-now");
    await expect(card.locator('[data-action="open"]')).toHaveAttribute("title", home + "/3");
    await message("library-delete", { id: book.id });
    await message("sync-now");
    expect((await kindle.goto(detail)).status()).toBe(404);
    await message("library-restore", { id: book.id });
    await message("sync-now");
    await kindle.goto(detail);
    await expect(kindle.getByText("Open saved page")).toHaveAttribute("href", home + "/3");
    await expect(kindle.locator("li a")).toHaveText(["Chapter 3", "Chapter 2", "Chapter 1"]);
  } finally {
    await phone.close();
    await kindle.close();
    await message("library-delete", { id: book.id });
    await message("sync-now");
  }
});
