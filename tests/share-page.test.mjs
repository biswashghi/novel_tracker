import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRoot } from "./sites/parser-harness.js";

const script = execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/share-page.mjs", import.meta.url))], { encoding: "utf8" });

function share(href, document) {
  const location = new URL(href);
  const context = vm.createContext({ URL, document, location, window: { location } });
  vm.runInContext(script, context);
  let shared;
  context.request = { completionFunction: (value) => { shared = value; } };
  vm.runInContext("ExtensionPreprocessingJS.run(request)", context);
  return JSON.parse(JSON.stringify(shared));
}

test("the share menu reads a chapter with that site's parser", () => {
  const url = "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother";
  const document = createRoot({ selectors: { ".fic-title h1": "Mother of Learning", ".chapter-title": "1. Good Morning Brother" } });
  const chapter = share(url, document);
  assert.equal(chapter.title, "Mother of Learning");
  assert.equal(chapter.lastReadChapterLabel, "1. Good Morning Brother");
  assert.equal(chapter.lastReadChapterUrl, url);
});

test("a page without its chapter text isn't ready to read from a link", () => {
  const url = "https://creativenovels.com/302045/chapter-1-the-boy/";
  assert.equal(share(url, createRoot({ selectors: { h1: "A new chapter awaits." } })).ready, false);
  assert.equal(share(url, createRoot({ selectors: { h1: "Chapter 1", ".entry-content, .chapter-content": "Text" } })).ready, true);
});

test("a page that breaks the parser still shares its link", () => {
  const url = "https://www.royalroad.com/fiction/1/x/chapter/2/y";
  assert.deepEqual(share(url, null), { lastReadChapterUrl: url, ready: false });
});

test("the share menu may open links only on supported sites", () => {
  const sites = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/share-page.mjs", import.meta.url)), "--sites"], { encoding: "utf8" }));
  assert.deepEqual(sites.find((site) => site.host === "royalroad.com"), { host: "royalroad.com", subdomains: true });
  assert.ok(sites.every((site) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site.host)));
});
