import { test, expect, extensionUrl } from "./fixtures/extension.js";

test("switching accounts requires an explicit merge and Escape always cancels", async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 320, height: 560 });
  await page.goto(extensionUrl(extensionId, "options.html"));
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.switchChoices = [];
    chrome.runtime.sendMessage = async (message) => {
      if (message.type === "novel-tracker:account-sign-in") {
        return { account: {
          needsAccountConfirmation: true,
          pendingEmail: "a-very-long-address@privaterelay.appleid.com",
          pendingProvider: message.payload.provider
        } };
      }
      if (["novel-tracker:account-confirm", "novel-tracker:account-cancel"].includes(message.type)) {
        window.switchChoices.push(message.type);
        return { account: { signedIn: false } };
      }
      return send(message);
    };
  });
  const dialog = page.getByRole("dialog", { name: "Switch sync accounts?" });
  const cancel = dialog.getByRole("button", { name: "Cancel sign-in" });
  for (const choice of ["cancel", "merge", "escape"]) {
    await page.locator(".sign-in-button").last().click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("a-very-long-address@privaterelay.appleid.com");
    await expect(dialog).toContainText("stay on this device when you sign out");
    await expect(dialog.getByRole("button")).toHaveCount(2);
    await expect(cancel).toBeFocused();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (choice === "escape") await page.keyboard.press("Escape");
    else if (choice === "cancel") await cancel.click();
    else await dialog.getByRole("button", { name: "Merge and sign in" }).click();
    await expect(dialog).toBeHidden();
  }
  await expect.poll(() => page.evaluate(() => window.switchChoices)).toEqual([
    "novel-tracker:account-cancel", "novel-tracker:account-confirm", "novel-tracker:account-cancel"
  ]);
});
