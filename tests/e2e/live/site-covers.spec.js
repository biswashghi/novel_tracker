import { test, expect } from "@playwright/test";
import { SITES } from "../../../src/sites/index.js";
import { coverPage, extractHomeCover } from "../../../src/lib/home-cover.js";
import { readBody } from "../../../src/lib/chapter-fetch.js";

// Probe one public work per adapter independently of chapter-page access.
// Use the loader's URL validation, byte limit, timeout and inert HTML parser.
// No third-party script runs and no image or reading history is downloaded.
for (const site of SITES.filter((entry) => entry.homeCover)) {
  test.describe(site.name + " (cover)", () => {
    test("book page cover URL", async ({ page }) => {
      const [layout] = (await import("../../sites/" + site.id + "/live.js")).default;
      const [sample] = layout.novels;
      const target = coverPage({ novelHomeUrl: sample.novelHomeUrl, lastReadChapterUrl: sample.url });
      expect(target).toBeTruthy();
      const response = await fetch(target.url, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8000)
      }).catch(() => null);
      test.skip(!response, "network or redirect");
      if (!response.ok) {
        await response.body?.cancel();
        test.skip(true, "HTTP " + response.status);
      }
      const html = await readBody(response);
      test.skip(/<title[^>]*>[^<]*(?:just a moment|access denied|verify you are human|attention required)/i.test(html), "bot challenge");
      await page.addScriptTag({ content: "globalThis.extractHomeCover = " + extractHomeCover.toString() });
      const found = await page.evaluate(({ html, target }) => Boolean(globalThis.extractHomeCover(html, target)), { html, target });
      test.info().annotations.push({ type: "home-cover", description: found ? "found" : "missing" });
    });
  });
}
