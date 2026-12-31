import { expect, test } from "@playwright/test";
import { chapterWork, nextChapter, paginate } from "../../server/kindle/chapter.js";
import { extractionScript } from "../../server/kindle/lightpanda.js";
import { parserSource } from "../../server/kindle/parser.js";
import { SITES } from "../../src/sites/index.js";
import { readerFixture } from "../sites/reader-fixture.js";
import { readerPage } from "../../server/kindle/views.js";

const paragraphs = [
  "By the time Mara reached the lighthouse, the tide had taken the road. A line of fence posts ran out into the bay and disappeared beneath a flock of sleeping gulls.",
  "She put the brass key in the lock. Before she could turn it, someone opened the door from inside.",
  "“You’re early,” said a boy in a coat two sizes too big for him.",
  "“The ferry leaves at six.”",
  "He looked past her at the empty water. “It used to.”",
  "On the wall behind him hung a map of the coast. Mara knew every inlet on that shore. She had drawn the map herself, one long winter when the lamps were low and the wind rattled the panes.",
  "But there, in a neat hand, someone had marked an island where she had left nothing but blue.",
  "The boy handed her a pencil and stepped aside. “You’d better come up and see for yourself.”"
];

async function openReader(browser, text = paragraphs) {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 600, height: 800 } });
  const chapter = {
    title: "The Cartographer’s Daughter", label: "Chapter 6 · The Missing Island",
    source: "BornToBeNovel", book: "example", pages: paginate(text), filters: {}, next: "token"
  };
  const posts = [];
  await page.route("**/*", route => {
    const request = route.request();
    const initial = request.url() === "https://reader.test/chapter";
    if (!initial) posts.push({
      path: new URL(request.url()).pathname, method: request.method(),
      fields: Object.fromEntries(new URLSearchParams(request.postData()))
    });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: initial ? readerPage(chapter, { csrf: "sample" }) : ""
    });
  });
  await page.goto("https://reader.test/chapter");
  await expect(page.locator("article:visible")).toContainText(text[0]);
  await page.context().setOffline(true);
  return { page, posts };
}

test("the Kindle turns pages and changes type offline, then submits only the next-chapter form", async ({ browser }) => {
  const { page, posts } = await openReader(browser);
  const current = page.locator("article:visible");
  const size = () => current.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  const normal = await size();
  await expect(page.locator("nav:visible")).toContainText("1 / 2");
  await expect(page.locator("article")).toHaveCount(2);
  await page.getByRole("link", { name: "Next →" }).click();
  await page.getByText("A+ Larger").click();
  expect(await size()).toBeGreaterThan(normal);
  await expect(current).toContainText(paragraphs.at(-1));
  await page.setViewportSize({ width: 360, height: 520 });
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("link", { name: "← Prev" }).click();
  await expect(current).toContainText(paragraphs[0]);
  await expect(page.getByText("A− Smaller")).toBeVisible();
  await page.getByRole("link", { name: "Next →" }).click();
  await expect(current).toContainText(paragraphs.at(-1));
  await expect(page.locator(".reader header")).toBeInViewport();
  expect(posts).toHaveLength(0);
  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Next chapter & save" }).click();
  await page.waitForURL("https://reader.test/kindle/read**");
  expect(posts).toEqual([{
    path: "/kindle/read", method: "POST", fields: { csrf: "sample", next: "token", size: "large" }
  }]);
  await page.close();
});

test("a long chapter stays in reading order with one visible page and no more requests", async ({ browser }) => {
  const text = Array.from({ length: 260 }, (_, i) => `${i + 1}. ${paragraphs[0]}`);
  const { page, posts } = await openReader(browser, text);
  expect(await page.locator("article p").allTextContents()).toEqual(text);
  const count = await page.locator("article").count();
  expect(count).toBeGreaterThan(50);
  for (const [name, target] of [["Next →", 2], ["Next →", 3], ["← Prev", 2], ["← Prev", 1]]) {
    await page.getByRole("link", { name }).click();
    await expect(page.locator("nav:visible")).toContainText(`${target} / ${count}`);
    await expect(page.locator("article:visible")).toHaveCount(1);
  }
  expect(posts).toHaveLength(0);
  await page.close();
});

async function openSource(page, site, url, body) {
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
  await page.goto(url);
  await page.addScriptTag({ content: await parserSource(site) });
  return extractionScript(site.kindleReader.paragraphs);
}

for (const site of SITES.filter(site => site.kindleReader)) {
  test(site.name + " reads only the saved chapter with its registered parser", async ({ page }) => {
    const fixture = await readerFixture(site);
    const story = fixture.prose?.(paragraphs) ?? paragraphs.map(text => `<p>${text}</p>`).join("");
    const content = `<p hidden>Hidden</p><aside><p>Ad</p></aside>${story}`;
    const body = `<!doctype html><meta charset="utf-8"><title>Test Book - Chapter 1</title>
      <p>Site introduction</p>${fixture.header.replaceAll("{n}", "1")}
      <h1 class="chapter-title chr-title">Chapter 1</h1>
      ${fixture.reader.replaceAll("{n}", "1").replace("{body}", content)}
      <nav><a href="${fixture.chapter(2)}">Next</a></nav>`;
    const script = await openSource(page, site, fixture.chapter(1), body);
    const result = await page.evaluate(script);
    expect(result?.paragraphs).toEqual(paragraphs);
    expect(result.label).toBeTruthy();
    const work = chapterWork(fixture.chapter(1), result.home);
    const next = nextChapter(fixture.chapter(1), work, result.next);
    // A creator's next post can be a different series.
    expect(next).toBe(fixture.post ? "" : fixture.chapter(2));
    await page.evaluate(() => {
      const root = globalThis.NovelTrackerPageMetadata.readerRoot(document, new URL(location.href));
      root.remove();
    });
    expect(await page.evaluate(script)).toBeNull();
  });

  if (site.identity.chapterAnchor) {
    test(site.name + " stops at the final post even when the thread has a next page", async ({ page }) => {
      const fixture = await readerFixture(site);
      const body = fixture.header + fixture.finalReader.replace("{body}", fixture.prose(paragraphs));
      const script = await openSource(page, site, fixture.chapter(2), body);
      const result = await page.evaluate(script);
      expect(result.paragraphs).toEqual(paragraphs);
      expect(result.label).toBe("Chapter 2");
      expect(result.next).toBeUndefined();
    });
  }
}
