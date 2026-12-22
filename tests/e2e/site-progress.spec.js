import { test, expect, extensionUrl, stubActiveTab } from "./fixtures/extension.js";
import { SITES } from "../../src/sites/index.js";

const story = Array.from({ length: 60 }, (_, i) =>
  `<p style="height:60px">Paragraph ${i} has enough synthetic text to remember a precise reading position.</p>`).join("");
const outside = "<p>Unrelated page text outside the chapter should never count as a reading position.</p>";

function delayed(heading) {
  return `<template>${heading}</template><script>
    setTimeout(() => {
      const template = document.querySelector("template");
      template.replaceWith(template.content);
    }, 750);
  </script>`;
}

for (const site of SITES) {
  const fixture = (await import(`../sites/${site.id}/reader.js`)).default;
  test(`${site.name} keeps the right bookmark across chapter and index visits`, async ({ context, serviceWorker, extensionId }) => {
    const { home, path, header, index = home, post, prefix = "" } = fixture;
    const origin = "https://" + prefix + site.hosts[0];
    const chapter = (n) => origin + path.replaceAll("{n}", n);
    await context.route(origin + "/**", async (route) => {
      const url = route.request().url();
      const n = url === chapter(1).split("#")[0] ? 1 : url === chapter(2).split("#")[0] ? 2 : 0;
      const heading = header.replaceAll("{n}", n);
      const rendered = n === 2 && fixture.delayed ? delayed(heading) : heading;
      const content = fixture.reader.replaceAll("{n}", n).replace("{body}", story);
      const chapterContent = n === 2 && fixture.delayedReader ? delayed(content) : content;
      const body = n ? `<title>Test Book | Chapter ${n}</title>${rendered}
        <h1 class="chapter-title chr-title">Chapter ${n}</h1>
        ${outside}${chapterContent}<footer>${outside}</footer>` : "<title>Index</title><h1>Index</h1>";
      await route.fulfill({ contentType: "text/html", body });
    });
    const reader = await context.newPage();
    await reader.goto(chapter(1));
    const popup = await context.newPage();
    const tab = await stubActiveTab(popup, serviceWorker, chapter(1));
    const loaded = () => serviceWorker.evaluate(async (tabId) => {
      const [probe] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => globalThis.NovelTrackerParserCore?.getSiteParsers().map((parser) => parser.id)
      });
      return probe.result;
    }, tab.id);
    await expect.poll(loaded).toEqual([site.id]);
    await popup.goto(extensionUrl(extensionId, "popup.html"));
    await expect(popup.locator("#title")).toHaveValue(post ? "Chapter 1" : fixture.title || "Test Book", { timeout: 4000 });
    expect(await loaded()).toEqual([site.id]);
    await popup.locator("#save-button").click();
    await expect(popup.locator("#status-message")).toContainText(/Added to your library|Bookmark updated/i);
    const library = () => popup.evaluate(async () => (await import("./lib/storage.js")).getNovels());
    await reader.goto(chapter(2));
    await expect.poll(async () => (await library())[0]?.lastReadChapterUrl, { timeout: 5000 }).toBe(chapter(2));
    await reader.getByText("Paragraph 20 has", { exact: false }).evaluate((node) => node.scrollIntoView());
    await reader.goto(origin + index);
    await expect.poll(() => popup.evaluate((url) => chrome.runtime.sendMessage({
      type: "novel-tracker:reading-position", payload: { url }
    }), chapter(2)), { timeout: 5000 }).toMatchObject({ paragraph: 20 });
    await reader.waitForTimeout(900); // let the content script's debounce and storage write settle
    const novels = await library();
    expect(novels).toHaveLength(1);
    expect(novels[0]).toMatchObject({
      novelHomeUrl: post ? chapter(2) : origin + home,
      lastReadChapterUrl: chapter(2), lastReadChapterLabel: "Chapter 2",
      lastReadOrdinal: { chapter: 2 }, coverImageUrl: ""
    });
    await reader.goto(chapter(2));
    await expect.poll(() => reader.getByText("Paragraph 20 has", { exact: false })
      .evaluate((node) => Math.abs(node.getBoundingClientRect().top)), { timeout: 5000 }).toBeLessThan(5);
    if (fixture.afterResume) await fixture.afterResume({ reader, library, expect });
    expect(new Set(novels[0].chapterHistory.map((event) => event.url))).toEqual(new Set([chapter(1), chapter(2)]));
  });
}
