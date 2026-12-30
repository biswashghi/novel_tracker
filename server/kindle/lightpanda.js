import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { siteForUrl, siteParserFiles } from "../../src/sites/index.js";
import { spawn } from "node:child_process";
import { chapterUrl, chapterWork, nextChapter } from "./chapter.js";

export function allowRequest(site, chapter, request, type) {
  const url = new URL(request.url);
  if (type === "document") return request.method === "GET" && url.href === chapter;
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      (!site.hosts.includes(url.hostname) && url.hostname !== site.kindleReader.apiHost)) return false;
  if (!["script", "stylesheet", "xhr", "fetch"].includes(type)) return false;
  return request.method === "GET" || (request.method === "POST" &&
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

// Lightpanda's debugging socket is only reachable on worker loopback.
async function withLightpanda(run) {
  const child = spawn("/usr/local/bin/lightpanda", [
    "serve", "--host", "127.0.0.1", "--port", "9222", "--http-proxy", "http://egress:3128"
  ], { stdio: "ignore", env: { HOME: "/tmp", LIGHTPANDA_DISABLE_TELEMETRY: "true" } });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let error;
  child.on("error", (cause) => { error = cause; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 22000);
  let socket;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (error || child.exitCode !== null || child.signalCode) throw error || new Error("Lightpanda exited");
      const response = await fetch("http://127.0.0.1:9222/json/version", {
        signal: AbortSignal.timeout(500)
      }).catch(() => null);
      if (response?.ok) break;
      await delay(25);
    }
    socket = new WebSocket("ws://127.0.0.1:9222/");
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("Lightpanda unavailable"));
    });
    let id = 0;
    let sessionId;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(new Error("Renderer closed"));
      socket.send(JSON.stringify({ id: ++id, method, params, sessionId }));
      pending.set(id, { resolve, reject });
    });
    socket.onclose = () => {
      for (const job of pending.values()) job.reject(new Error("Lightpanda closed"));
      pending.clear();
    };
    let paused;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const job = pending.get(message.id);
      if (job) {
        pending.delete(message.id);
        if (message.error) job.reject(new Error(message.error.message));
        else job.resolve(message.result);
      } else if (message.method === "Fetch.requestPaused" && message.sessionId === sessionId) {
        paused(message.params).catch(() => socket.close());
      }
    };
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
    await send("Page.enable");
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (exceptionDetails) return null;
      return result.value;
    };
    return await run(send, evaluate, (handler) => { paused = handler; });
  } finally {
    clearTimeout(timer);
    socket?.close();
    child.kill("SIGKILL");
    await closed;
  }
}

const extract = (selector) => `(${readProse.toString()})(${JSON.stringify(selector)})`;

export async function checkLightpanda() {
  await withLightpanda(async (_send, evaluate) => {
    const line = "A lamp stood on the windowsill. ".repeat(6);
    await evaluate(`document.open(); document.write('<html><body><article><p>${line}</p><p>${line}</p><p>${line}</p><p hidden>Private</p></article></body></html>'); document.close();
      globalThis.NovelTrackerPageMetadata = {
        readerRoot: (root) => root.querySelector("article"),
        extractPageMetadata: () => ({ lastReadChapterLabel: "Chapter 1" })
      }; true`);
    const result = await evaluate(extract("p"));
    if (result?.paragraphs.length !== 3 || result.label !== "Chapter 1") throw new Error("Lightpanda check failed");
  });
}

// Fetch one hop through the restricted CONNECT proxy. Never pass credentials,
// follow redirects, or relay arbitrary page-supplied headers to the proxy.
async function fetchResource(request) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (/^(accept|content-type|origin|referer|user-agent|accept-language)$/i.test(name)) headers.set(name, value);
  }
  const res = await fetch(request.url, {
    method: request.method, headers, body: request.postData, redirect: "error", signal: AbortSignal.timeout(8000)
  });
  if (!res.ok || !res.body) throw new Error("Source unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error("Resource too large");
    chunks.push(chunk);
  }
  const responseHeaders = [...res.headers].filter(([name]) =>
    !["content-encoding", "content-length", "transfer-encoding", "set-cookie"].includes(name))
    .map(([name, value]) => ({ name, value }));
  return { responseCode: res.status, responseHeaders, body: Buffer.concat(chunks).toString("base64") };
}

// A button can update the URL asynchronously. Use the actual destination
// only if it matches both the site's expected chapter ID and the same work.
export async function buttonDestination(site, chapter, evaluate) {
  const expected = await evaluate(`location.href === ${JSON.stringify(chapter)} && (${site.kindleReader.clickNext.toString()})()`);
  if (!expected) return;
  for (let attempt = 0; attempt < 15; attempt++) {
    const href = await evaluate("location.href");
    if (href && href !== chapter) {
      const next = nextChapter(chapter, chapterWork(chapter), href);
      return next && site.identity.chapter(next) === expected ? next : undefined;
    }
    await delay(100);
  }
}

export async function renderChapter(chapter) {
  if (!chapter || chapterUrl(chapter) !== chapter) return null;
  const site = siteForUrl(chapter);
  const files = await Promise.all(siteParserFiles([site]).map((file) =>
    readFile(new URL("../../src/" + file, import.meta.url), "utf8")));
  return withLightpanda(async (send, evaluate, intercept) => {
    let requests = 0;
    let failed = false;
    const assets = new Map();
    intercept(async ({ requestId, request, resourceType }) => {
      const type = resourceType.toLowerCase();
      try {
        if (++requests <= 550 && allowRequest(site, chapter, request, type)) {
          const asset = type === "script" || type === "stylesheet";
          const response = (asset && assets.get(request.url)) || await fetchResource(request);
          if (asset) assets.set(request.url, response);
          return await send("Fetch.fulfillRequest", { requestId, ...response });
        }
      } catch {
        if (type === "document") failed = true;
      }
      await send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: files.join("\n;\n") });
    await send("Page.navigate", { url: chapter });
    for (let attempt = 0; attempt < 48 && !failed; ++attempt) {
      const result = await evaluate(`location.href === ${JSON.stringify(chapter)} && ${extract(site.kindleReader.paragraphs)}`);
      if (result) {
        if (!result.next && site.kindleReader.clickNext) {
          // Navigation is optional. Never discard a readable chapter if it fails.
          result.next = await buttonDestination(site, chapter, evaluate).catch(() => undefined);
        }
        return result;
      }
      await delay(300);
    }
    return null;
  });
}
