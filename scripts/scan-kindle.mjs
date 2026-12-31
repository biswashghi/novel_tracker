// One anonymous browser visit and one isolated reader check per eligible chapter. Two
// browser contexts can replay the same responses in memory with networking off.
import { chromium } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { SITES, siteForUrl, siteParserFiles } from "../src/sites/index.js";
import { withReaderScan } from "./kindle-reader-scan.mjs";
import { saveReport } from "./kindle-report.mjs";
import { PROFILE, missing, applyProfile, syntax, restrictHtml, readable, comparable, classify, overall, readerResult, reason } from "./kindle-compatibility.mjs";

const folder = new URL("../build/kindle-compatibility/", import.meta.url);
const selected = process.argv.slice(2);
const sites = SITES.filter(site => !selected.length || selected.includes(site.id));
if (selected.some(id => !sites.some(site => site.id === id))) throw new Error("Use site IDs from src/sites/index.js");
const start = new Date().toISOString();
// On hosted Linux runners Ubuntu permits Chrome Stable's sandbox through
// its packaged AppArmor profile. Do not disable the sandbox for live pages.
const channel = process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined;
const browser = await chromium.launch({ channel, chromiumSandbox: true });
const options = { viewport: { width: 636, height: 740 }, serviceWorkers: "block", acceptDownloads: false };
const maxBytes = 36 * 1024 * 1024;
const key = req => req.method() + " " + req.url().split("#")[0] + " " + (req.postData() || "");
const scriptKinds = new Set(["script", "document"]);
const runtimeNames = [...new Set(Object.values(missing).flat())];
const ignore = new Set(["font", "media", "ping", "manifest", "eventsource"]);
const partial = selected.length ? "subset" : "report";
await mkdir(folder, { recursive: true });

async function sourceFor(site) {
  const files = siteParserFiles([site]);
  return (await Promise.all(files.map(file => readFile(new URL("../src/" + file, import.meta.url), "utf8")))).join("\n;\n");
}

// Count visible reader content only. Avoid treating a title, a menu, a
// spinner or an access screen as a chapter. Never write chapter text to disk.
function measure() {
  const blocked = /just a moment|attention required|access denied|verify you are human|security check|captcha|^sign in|^login|checking your browser/i.test(document.title) ||
    document.querySelector("#challenge-form, #cf-challenge-running, [data-cf-challenge], .post-password-form, .chapter-locked");
  if (blocked) return { blocked: "Challenge or login" };
  const root = window.NovelTrackerPageMetadata.readerRoot(document, new URL(location.href));
  if (!root || root === document || !root.getClientRects().length || getComputedStyle(root).visibility === "hidden") {
    return { chars: 0, images: 0 };
  }
  const text = (root.innerText || "").replace(/\s+/g, " ").trim();
  const images = Array.from(root.querySelectorAll("img")).filter(img =>
    img.complete && img.naturalWidth >= 240 && img.naturalHeight >= 300 && img.getBoundingClientRect().height > 100).length;
  return { text, images };
}

async function observe(page, parser, fixture, anchors = null) {
  if (fixture.locked && await fixture.locked(page)) return { blocked: "Locked preview" };
  // Some apps reload on a failed module. Install the reader detector in
  // the same evaluation as the measurement so it survives navigation.
  const probe = "(() => { if (!window.NovelTrackerPageMetadata) {\n" + parser +
    "\n} return (" + measure.toString() + ")(); })()";
  let sample;
  const deadline = Date.now() + 6500;
  do {
    let data;
    try {
      data = await page.evaluate(probe);
    } catch (error) {
      if (!error.message.includes("Execution context was destroyed")) throw error;
      await delay(250);
      continue;
    }
    if (data.blocked) return data;
    const { text = "", images } = data;
    sample = { chars: text.length, images, matches: (anchors || []).filter(piece => text.includes(piece)).length };
    if (text.length >= 350 && !anchors) {
      sample.anchors = [0.15, 0.3, 0.5, 0.7, 0.85].map(p => text.slice(Math.floor(text.length * p), Math.floor(text.length * p) + 32));
    }
    if (readable(sample) && (!anchors?.length || sample.matches >= 3)) break;
    await delay(400);
  } while (Date.now() < deadline);
  return sample || { blocked: "Unstable navigation" };
}

function capture(page, cache, row) {
  const pending = [];
  let bytes = 0;
  page.on("response", response => {
    const request = response.request();
    let type = request.resourceType();
    // Chromium can mark module preloads as "other" and reuse the response
    // later without emitting a second request when the app imports it.
    if (type === "other" && /javascript|ecmascript/i.test(response.headers()["content-type"])) type = "script";
    if (!["document", "stylesheet", "script", "fetch", "xhr", "image", "other"].includes(type)) return;
    if (bytes > maxBytes || pending.length >= 450) { row.limited = true; return; }
    const headers = response.headers();
    if (Number(headers["content-length"]) > 5 * 1024 * 1024) { row.limited = true; return; }
    pending.push((async () => {
      const status = response.status();
      const body = status >= 300 && status < 400 ? Buffer.alloc(0) : await response.body();
      if (bytes + body.length > maxBytes) { row.limited = true; return; }
      bytes += body.length;
      // Replaying duplicate or transport-specific headers can make Chromium
      // discard an otherwise valid response. Keep page policy and MIME only.
      for (const name of Object.keys(headers)) {
        if (!/^(content-type|content-security-policy|x-content-type-options|location|access-control-.*|cross-origin-.*)$/.test(name)) delete headers[name];
        else headers[name] = headers[name].replace(/[\r\n]+/g, ", ");
      }
      cache.set(key(request), { type, status, headers, body });
    })().catch(() => { row.dropped++; }));
  });
  return () => Promise.all(pending);
}

function prepare(cache, row) {
  const hits = new Set();
  function inspect(source) {
    if (!source.trim()) return false;
    row.scripts++;
    const operators = syntax(source);
    if (operators.includes("unparsed")) { row.unparsed++; return false; }
    for (const operator of operators) hits.add(operator);
    if (operators.length) row.rejected++;
    return operators.length > 0;
  }
  for (const entry of cache.values()) {
    if (!scriptKinds.has(entry.type) || entry.status !== 200) continue;
    const src = entry.body.toString("utf8");
    if (entry.type === "script") {
      if (inspect(src)) entry.skip = true;
    } else {
      const changed = restrictHtml(src, inspect);
      if (src !== changed) {
        if (src.includes("\uFFFD")) row.limited = true;
        else entry.changed = Buffer.from(changed);
      }
    }
  }
  row.operators = [...hits].sort();
}

async function replay(cache, row, fixture, parser, anchors, url, limited) {
  const context = await browser.newContext({ ...options, offline: true });
  try {
    // The cache is the only source of responses. Let readers that check
    // navigator.onLine request their resources from it in both replays.
    await context.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    if (limited) await context.addInitScript(applyProfile, missing);
    const page = await context.newPage();
    if (limited) page.on("pageerror", error => {
      for (const name of runtimeNames) {
        if (new RegExp("\\b" + name + "\\b").test(error.message) && !row.runtime.includes(name)) row.runtime.push(name);
      }
    });
    await context.route("**/*", async route => {
      const item = cache.get(key(route.request()));
      if (!item || (limited && item.skip)) return route.abort();
      await route.fulfill({ status: item.status, headers: item.headers, body: limited && item.changed || item.body });
    });
    await page.goto(url, { waitUntil: "commit", timeout: 7000 });
    await page.waitForLoadState("domcontentloaded", { timeout: 2200 }).catch(() => {});
    await delay(1600);
    return await observe(page, parser, fixture, anchors);
  } catch {
    return { blocked: "Replay unavailable" };
  } finally {
    await context.close();
  }
}

async function visit(site, fixture, novel, parser) {
  const row = { url: novel.url, layout: fixture.site, scripts: 0, rejected: 0, unparsed: 0, dropped: 0, operators: [], runtime: [] };
  const cache = new Map();
  const context = await browser.newContext(options);
  let anchors, replayUrl;
  try {
    const page = await context.newPage();
    const finish = capture(page, cache, row);
    let images = 0;
    await context.route("**/*", route => {
      const req = route.request();
      const type = req.resourceType();
      const url = new URL(req.url());
      if (!["https:", "http:"].includes(url.protocol) || ignore.has(type) ||
          (type === "document" && (req.frame() !== page.mainFrame() || siteForUrl(req.url()) !== site)) ||
          (type === "image" && ++images > 24)) return route.abort();
      return route.continue();
    });
    const response = await page.goto(novel.url, { waitUntil: "commit", timeout: 18000 });
    row.status = response?.status() || 0;
    if (row.status !== 200) {
      row.reason = "HTTP " + row.status;
      return row;
    }
    replayUrl = response.url();
    if (siteForUrl(replayUrl) !== site) { row.reason = "Redirected off site"; return row; }
    await page.waitForLoadState("domcontentloaded", { timeout: 8500 }).catch(() => {});
    await delay(1600);
    row.live = await observe(page, parser, fixture);
    anchors = row.live.anchors || [];
    delete row.live.anchors;
    await Promise.race([finish(), delay(2500)]);
  } catch (error) {
    row.reason = error.message.match(/net::(ERR_[A-Z_]+)/)?.[1] ||
      (error.name === "TimeoutError" ? "Navigation timeout" : "Page unavailable");
    return row;
  } finally {
    await context.close();
  }
  prepare(cache, row);
  if (!readable(row.live)) return row;
  row.profile = await replay(cache, row, fixture, parser, anchors, replayUrl, true);
  if (!comparable(row.profile, row.live)) row.control = await replay(cache, row, fixture, parser, anchors, replayUrl, false);
  return row;
}

const results = [];
async function scan(site, probe) {
  const fixtures = (await import(`../tests/sites/${site.id}/live.js`)).default;
  const parser = await sourceFor(site);
  const rows = [];
  let rateLimited = false;
  for (const fixture of fixtures) {
    for (const novel of fixture.novels) {
      if (siteForUrl(novel.url) !== site) throw new Error("Unexpected fixture for " + site.id);
      let row;
      if (rateLimited) row = { url: novel.url, reason: "Stopped after HTTP 429" };
      else row = await visit(site, fixture, novel, parser);
      if (row.status === 429) rateLimited = true;
      row.result = classify(row);
      row.note = reason(row);
      // Do not turn a failed browser replay into a reader failure. Respect
      // rate limits even when the other check would normally be independent.
      row.reader = !site.kindleReader ? "Not configured" :
        rateLimited ? "Unverified" : await probe(novel);
      console.log(site.id, rows.length + 1, "browser:", row.result, row.note, "reader:", row.reader);
      rows.push(row);
      if (rows.length < fixture.novels.length) await delay(1000);
    }
  }
  const result = {
    id: site.id, name: site.name, result: overall(rows), reader: readerResult(rows), rows
  };
  results.push(result);
  await writeFile(new URL(site.id + ".json", folder), JSON.stringify(result, null, 2) + "\n");
}

try {
  await withReaderScan(sites, async probe => {
    for (const site of sites) await scan(site, probe);
  });
} finally {
  await browser.close();
}
results.sort((a, b) => a.name.localeCompare(b.name));
const report = { profile: PROFILE, start, end: new Date().toISOString(), browser: browser.version(), results };
await saveReport(folder, partial, report);
console.log("Finished", results.length, "sites", new URL(partial + ".html", folder).pathname);
