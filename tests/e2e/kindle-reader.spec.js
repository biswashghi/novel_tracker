import { expect, test } from "@playwright/test";
import { paginate } from "../../server/kindle/chapter.js";
import { readProse } from "../../server/kindle/chromium.js";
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

test("the reader changes type size and turns pages with JavaScript off", async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 600, height: 800 } });
  const chapter = {
    id: "sample", title: "The Cartographer’s Daughter", label: "Chapter 6 · The Missing Island",
    source: "Chikari", book: "example", pages: paginate(paragraphs), filters: {}, next: "next"
  };
  await page.route("https://reader.test/**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: readerPage(chapter, { csrf: "sample" }, Number(query.get("p")), query.get("size") === "large")
    });
  });
  await page.goto("https://reader.test/kindle/read?p=1");
  await expect(page.locator("article")).toContainText(paragraphs[0]);
  await expect(page.locator("nav")).toContainText("1 / 2");
  await page.getByText("Next →").click();
  await page.getByText("A+ Larger").click();
  await expect(page.locator("article.large")).toContainText(paragraphs.at(-1));
  await expect(page.getByRole("button", { name: "Next chapter & save" })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.getByText("← Prev").click();
  await expect(page.locator("article.large")).toContainText(paragraphs[0]);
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
