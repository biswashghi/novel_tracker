import { siteForUrl } from "../sites/index.js";
import { readBody } from "./chapter-fetch.js";

// A saved/imported URL is not permission to fetch arbitrary pages. Only
// accept the public work route for the same adapter and book.
export function coverPage(novel) {
  const site = siteForUrl(novel.novelHomeUrl);
  if (!site?.homeCover || site !== siteForUrl(novel.lastReadChapterUrl)) return null;
  const home = new URL(novel.novelHomeUrl);
  if (home.protocol !== "https:" || home.port || home.username || home.password ||
      !site.hosts.some((host) => home.hostname === host || home.hostname === "www." + host) ||
      !site.homeCover.path.test(home.pathname)) return null;
  const work = site.identity.work(home.href);
  const chapterWork = site.identity.work(novel.lastReadChapterUrl);
  if (!work || (chapterWork && chapterWork !== work)) return null;
  return { url: home.origin + home.pathname, selector: site.homeCover.selector(work) };
}

export function extractHomeCover(html, { url, selector }) {
  // Template contents are inert. Never insert the site's markup into the
  // extension page or use its base URL, scripts, frames or styles.
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = template.content;
  if (/just a moment|access denied|verify you are human/i.test(root.querySelector("title")?.textContent)) return "";
  const image = root.querySelector(selector);
  const sources = [image?.dataset.src, image?.dataset.lazySrc, image?.getAttribute("src"),
    ...Array.from(root.querySelectorAll('meta[property="og:image"]'), (meta) => meta.content)];
  for (const value of sources) {
    if (!value || /favicon|placeholder/i.test(value)) continue;
    try {
      const cover = new URL(value, url);
      if (cover.protocol === "https:" && !cover.username && !cover.password) return cover.href;
    } catch {
      // Fall through to the next candidate.
    }
  }
  return "";
}

async function fetchCover(page) {
  const response = await fetch(page.url, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8000)
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
    await response.body?.cancel();
    return "";
  }
  return extractHomeCover(await readBody(response), page);
}

// Limit work to visible books. Remember misses as well as hits through
// sorting, typing in search, and background library refreshes.
export function createCoverLoader(enabled) {
  const results = new Map();
  const waiting = new WeakMap();
  const visible = new Set();
  let active = 0;
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && target.isConnected) visible.add(target);
      else visible.delete(target);
    }
    pump();
  });

  function pump() {
    for (const element of visible) {
      if (active >= 2) break;
      visible.delete(element);
      if (element.isConnected) waiting.get(element)?.();
    }
  }

  return {
    reset() {
      observer.disconnect();
      visible.clear();
    },
    unobserve(element) {
      observer.unobserve(element);
      visible.delete(element);
      waiting.delete(element);
    },
    observe(element, novel, show) {
      if (!enabled.checked) return;
      const page = coverPage(novel);
      if (!page) return;
      const start = () => {
        if (active >= 2 || !enabled.checked) return;
        observer.unobserve(element);
        waiting.delete(element);
        if (!results.has(page.url)) {
          active++;
          results.set(page.url, fetchCover(page).catch(() => "").finally(() => {
            active--;
            pump();
          }));
        }
        results.get(page.url).then((url) => {
          if (url && element.isConnected && enabled.checked && url !== novel.coverImageUrl) show(url);
        });
      };
      waiting.set(element, start);
      observer.observe(element);
    }
  };
}
