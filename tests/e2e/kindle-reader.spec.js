import { expect, test } from "@playwright/test";
import { paginate } from "../../server/kindle/chapter.js";
import wtr from "../../src/sites/wtrlab/site.js";
import { buttonDestination, readProse } from "../../server/kindle/lightpanda.js";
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
    source: "Chikari", book: "example", pages: paginate(text), filters: {}, next: "token"
  };
  const posts = [];
  await page.route("https://reader.test/**", (route) => {
    if (route.request().url() === "https://reader.test/kindle") {
      return route.fulfill({ contentType: "text/html", body: '<form method="post" action="/kindle/read"><button>Read</button></form>' });
    }
    posts.push({ method: route.request().method(), fields: Object.fromEntries(new URLSearchParams(route.request().postData())) });
    const fields = posts.at(-1).fields;
    const current = fields.next === chapter.next ? {
      ...chapter, next: null, label: "Chapter 7 · Across the Bay",
      large: fields.size === "large", pages: [["The lamp had gone out."]]
    } : chapter;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "cache-control": "private, no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" },
      body: readerPage(current, { csrf: "sample" })
    });
  });
  await page.goto("https://reader.test/kindle");
  await page.getByRole("button", { name: "Read" }).click();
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
  expect(posts).toEqual([{ method: "POST", fields: {} }]);
  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Next chapter & save" }).click();
  await expect(page.locator(".reader .book")).toContainText("Chapter 7 · Across the Bay");
  await expect(current).toHaveText("The lamp had gone out.");
  await expect(page.getByText("A− Smaller")).toBeVisible();
  await expect(page.getByRole("link", { name: "Book details" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next chapter & save" })).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual({ method: "POST", fields: { csrf: "sample", next: "token", size: "large" } });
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
  expect(posts).toHaveLength(1);
  await page.close();
});

test("the source browser extracts visible reader paragraphs and ignores the rest of the page", async ({ page }) => {
  await page.setContent(`<p>Site introduction</p><main><p hidden>Hidden</p><aside><p>Ad</p></aside>
    ${paragraphs.map((text) => `<p>${text}</p>`).join("")}</main>
    <nav><a href="https://example.test/book/2">Next</a></nav>`);
  await page.evaluate(() => {
    globalThis.NovelTrackerPageMetadata = {
      readerRoot: (root) => root.querySelector("main") || root,
      extractPageMetadata: () => ({ lastReadChapterLabel: "Chapter 1", novelHomeUrl: "https://example.test/book" })
    };
  });
  const result = await page.evaluate(readProse, "p");
  expect(result.paragraphs).toEqual(paragraphs);
  expect(result.next).toBe("https://example.test/book/2");
  await page.evaluate(() => document.querySelector("main").replaceWith(...document.querySelector("main").children));
  expect(await page.evaluate(readProse, "p")).toBeNull();
});

test("WTR-LAB clicks one matching counter and ignores disabled, stale and unrelated Next buttons", async ({ page }) => {
  const url = "https://wtr-lab.com/en/novel/123/test-book/chapter-2";
  const toolbar = (count, attrs = "") => `<div><button>Prev</button><div class="chapter-status">
      <small><span>Ch. ${count}</span></small><small class="percent"><span>0.7%</span></small></div>
    <button type="button" ${attrs}>Next</button></div>`;
  await page.route("https://wtr-lab.com/**", (route) => route.fulfill({
    contentType: "text/html",
    body: `<div id="tracker-2" class="chapter-tracker active"></div>
      <button type="button">Next</button>
      ${toolbar("2 / 20", "hidden")}${toolbar("2 / 20", "disabled")}${toolbar("2 / 20", 'aria-disabled="true"')}
      ${toolbar("1 / 20")}${toolbar("2 / 2")}${toolbar("2 / 285", 'id="correct"')}${toolbar("2 / 2850")}
      <script>
        window.clicks = [];
        document.addEventListener("click", (event) => {
          window.clicks.push(event.target.id);
          setTimeout(() => history.pushState({}, "", "chapter-3"), 30);
        });
      </script>`
  }));
  await page.goto(url);
  const evaluate = (expression) => page.evaluate(expression);
  expect(await buttonDestination(wtr, url, evaluate)).toBe(url.replace("chapter-2", "chapter-3"));
  expect(await page.evaluate(() => window.clicks)).toEqual(["correct"]);
  expect(await buttonDestination(wtr, page.url(), evaluate)).toBeUndefined();
  expect(await page.evaluate(() => window.clicks)).toEqual(["correct"]);
});
