import { test, expect, extensionUrl, assertLocalStackConfig } from "./fixtures/extension.js";
import { api, credentials, pairKindle } from "./fixtures/kindle.js";

test.beforeAll(assertLocalStackConfig);

test("extension and Kindle round-trip status, bookmarks, stale forms, deletion and restore", async ({
  browser, context, extensionId, serviceWorker
}) => {
  await serviceWorker.evaluate(() => chrome.storage.local.set({
    "novel-tracker:new-chapter-settings": { enabled: false }
  }));
  const library = await context.newPage();
  await library.goto(extensionUrl(extensionId, "options.html"));
  const [login] = await Promise.all([
    context.waitForEvent("page"),
    library.locator(".sign-in-button").first().click()
  ]);
  await login.locator("#username").fill(credentials.username);
  await login.locator("#password").fill(credentials.password);
  await login.locator("#kc-login").click();
  await expect(library.locator("#sync-detail")).toContainText(/synced/i, { timeout: 20000 });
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
    await kindle.getByLabel("Search library").fill(title);
    await kindle.getByRole("button", { name: "Search" }).click();
    await expect(kindle.locator(".book")).toHaveCount(1);
    await expect(kindle.getByText("Open ↗")).toHaveAttribute("href", home + "/1");
    await kindle.locator(".book").click();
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
    await kindle.locator("[name=label]").fill("Chapter 3");
    await kindle.locator("[name=url]").fill(home + "/3");
    await kindle.getByText("Save bookmark").click();
    await expect(kindle.getByText("Saved to your library.")).toBeVisible();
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
