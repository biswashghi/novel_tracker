import { setTimeout as delay } from "node:timers/promises";
import { access, readFile } from "node:fs/promises";
import { siteForUrl, siteParserFiles } from "../../src/sites/index.js";
import { chapterUrl } from "./chapter.js";

export function allowRequest(site, chapter, request) {
  const url = new URL(request.url());
  const type = request.resourceType();
  if (type === "document") return request.method() === "GET" && url.href === chapter;
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      (!site.hosts.includes(url.hostname) && url.hostname !== site.kindleReader.apiHost)) return false;
  if (!["script", "stylesheet", "xhr", "fetch"].includes(type)) return false;
  return request.method() === "GET" || (request.method() === "POST" &&
    url.origin === new URL(chapter).origin && url.pathname === site.kindleReader.post);
}

// Runs in the anonymous source page. Return text only, never its HTML.
export function readProse(selector) {
  const parser = globalThis.NovelTrackerPageMetadata;
  const root = parser.readerRoot(document, new URL(location.href));
  if (root === document) return null;
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[hidden], [aria-hidden="true"], aside, form, [inert]');
  const paragraphs = Array.from(root.querySelectorAll(selector)).filter((el) => visible(el) && !el.closest("nav"))
    .map((el) => el.innerText.trim()).filter(Boolean);
  const length = paragraphs.reduce((size, p) => size + p.length, 0);
  if (paragraphs.length < 3 || paragraphs.length > 3000 || length < 400 || length > 150000) return null;
  const meta = parser.extractPageMetadata();
  if (meta.isChapterPage === false || meta.autoProgressReady === false) return null;
  const next = Array.from(document.links).find((a) => visible(a) &&
    (a.rel === "next" || /^next\b/i.test(a.innerText.trim()) || /^next\b/i.test(a.getAttribute("aria-label"))));
  return { paragraphs, home: meta.novelHomeUrl, label: meta.lastReadChapterLabel, next: next?.href };
}

// The lightweight production API image does not ship a browser. Check
// prerequisites before offering Read on an explicitly enabled instance.
export async function createChapterRenderer(proxy) {
  const { chromium } = await import("playwright");
  await access(chromium.executablePath());
  return (chapter) => renderChapter(chapter, chromium, proxy);
}

export async function renderChapter(chapter, chromium, proxy) {
  if (!chapter || chapterUrl(chapter) !== chapter) return null;
  const site = siteForUrl(chapter);
  const files = await Promise.all(siteParserFiles([site]).map((file) =>
    readFile(new URL("../../src/" + file, import.meta.url), "utf8")));
  const browser = await chromium.launch({ chromiumSandbox: true, env: {}, timeout: 7000 });
  const timer = setTimeout(() => browser.close().catch(() => {}), 20000);
  try {
    const context = await browser.newContext({ proxy, serviceWorkers: "block", acceptDownloads: false });
    const page = await context.newPage();
    let requests = 0;
    const assets = new Map();
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        if (++requests > 550 || request.frame() !== page.mainFrame() || !allowRequest(site, chapter, request)) {
          return await route.abort();
        }
        // A browser-followed redirect could leave the allowed origin without
        // being intercepted again. Fetch exactly one hop and reject redirects.
        const asset = ["script", "stylesheet"].includes(request.resourceType());
        const response = (asset && assets.get(request.url())) || await route.fetch({ maxRedirects: 0, timeout: 8000 });
        if (asset && response.ok()) assets.set(request.url(), response);
        if (response.status() >= 300 && response.status() < 400) return await route.abort();
        await route.fulfill({ response });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.addInitScript({ content: files.join("\n;\n") });
    const response = await page.goto(chapter, { waitUntil: "domcontentloaded", timeout: 12000 });
    if (!response?.ok()) return null;
    // Keep each observation atomic, including during a source-page reload.
    for (let attempt = 0; attempt < 48 && browser.isConnected(); ++attempt) {
      const data = await page.evaluate(readProse, site.kindleReader.paragraphs).catch(() => null);
      if (data && chapterUrl(page.url()) === chapter) return data;
      await delay(300);
    }
    return null;
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}
