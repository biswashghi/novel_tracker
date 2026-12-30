import { test, expect, extensionUrl } from "./fixtures/extension.js";
import { sampleShelf } from "../fixtures/library-parity.js";
import { browse } from "../../server/kindle/library.js";

test("packaged library preserves linked searches, sort order and source-specific resume", async ({
  context, serviceWorker, extensionId
}) => {
  const state = sampleShelf();
  await serviceWorker.evaluate((snapshot) => chrome.storage.local.set({
    "novel-tracker:sync-state": snapshot,
    "novel-tracker:new-chapter-settings": { enabled: false }
  }), state);
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, "options.html"));
  const ids = () => page.locator("#library .card").evaluateAll((cards) => cards.map((card) => card.dataset.id));
  const search = page.locator("#search");
  await expect.poll(ids).toEqual(["sky", "ocean", "dusk", "sun", "orchard", "river"]);
  const labels = ["Reading", "Paused", "Completed", "Dropped"];
  await expect(page.locator("#status-filter option")).toHaveText(["All", ...labels]);
  const popup = await context.newPage();
  await popup.goto(extensionUrl(extensionId, "popup.html"));
  await expect(popup.locator("#status option")).toHaveText(labels);
  await popup.close();
  for (const sort of ["title", "source", "stale", "added", "updated"]) {
    await page.locator("#sort").selectOption(sort);
    // Compare the packaged browser path with both pages of the server shelf.
    const combined = [1, 2].flatMap((number) => browse(state, { sort, page: number }).items.map((work) => work.id));
    await expect.poll(ids).toEqual(combined);
  }
  for (const q of [" ÉTÉ ", "summer", "mirror", "daffodils"]) {
    await search.fill(q);
    await expect.poll(ids).toEqual(["orchard"]);
  }
  await search.fill("chapter 3");
  await expect.poll(ids).toEqual([]);
  await search.fill("mirror");
  await page.locator("#status-filter").selectOption("paused");
  await expect.poll(ids).toEqual(["orchard"]);
  await expect(page.locator('#library [data-action="open"]')).toHaveAttribute("title", "https://example.test/mirror/1");
  await page.locator(".card-toggle").click();
  await page.locator('[data-action="edit"]').first().click();
  await expect(page.locator('select[name="status"] option')).toHaveText(labels);
});
