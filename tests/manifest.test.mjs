import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { parserFilesForUrl, readTabMetadata } from "../src/lib/site-parser-files.js";
import { SITES, siteMatchPatterns, withSiteEntries } from "../src/sites/index.js";

const manifest = withSiteEntries(JSON.parse(await readFile(new URL("../src/manifest.json", import.meta.url), "utf8")));

test("manifest limits automatic host access to supported novel sites", () => {
  const patterns = siteMatchPatterns();
  assert.deepEqual(manifest.host_permissions, [...patterns, ...SITES.filter((site) => site.sourceHost).map((site) => `https://${site.sourceHost}/*`), "https://api.novel.bghimire.com/*", "https://auth.novel.bghimire.com/*"]);
  assert.deepEqual(manifest.content_scripts.flatMap((script) => script.matches), patterns);
  // One named site per pattern: never a wildcard host or plain http.
  for (const pattern of patterns) assert.match(pattern, /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\*$/);
});

test("manifest grants only the account capabilities used by optional sync", () => {
  assert.ok(manifest.permissions.includes("identity"));
  assert.ok(manifest.permissions.includes("alarms"));
});

test("manifest does not request the broad tabs permission", () => {
  // The popup's only tabs-API call is tabs.query({ active: true }), which
  // activeTab already covers once the toolbar action is clicked. Requesting
  // "tabs" adds a "Read your browsing activity" warning to every store
  // listing and buys nothing.
  assert.ok(!manifest.permissions.includes("tabs"));
  assert.ok(manifest.permissions.includes("activeTab"));
});

test("content scripts load the same parsers, in the same order, as the popup injects", () => {
  assert.equal(manifest.content_scripts.length, SITES.length);
  for (const site of SITES) {
    const script = manifest.content_scripts.find((entry) => entry.matches.includes(siteMatchPatterns([site])[0]));
    const files = ["lib/parser-core.js", ...(site.parserHelper ? [site.parserHelper] : []), `sites/${site.id}/parser.js`, "lib/page-metadata.js"];
    assert.deepEqual(script.js, [...files, "content-script.js"]);
    assert.equal(script.run_at, "document_idle");
    for (const host of site.hosts) {
      assert.deepEqual(parserFilesForUrl("https://" + host + "/path"), files);
      assert.deepEqual(parserFilesForUrl("https://m." + host + "/path"), site.subdomains === false
        ? ["lib/parser-core.js", "lib/page-metadata.js"] : files);
    }
  }
});

test("manual saving uses the generic extractor on unsupported hosts and one parser on supported pages", async () => {
  for (const url of ["https://example.org/story", "https://royalroad.com.example.org/story", "https://m.webnovel.com/book/1"]) {
    const requests = [];
    const scripting = { async executeScript(request) {
      requests.push(request);
      return request.func ? [{ result: { lastReadChapterUrl: url } }] : [];
    } };
    assert.deepEqual(await readTabMetadata(scripting, { id: 23, url }), { lastReadChapterUrl: url });
    assert.deepEqual(requests[0], { target: { tabId: 23 }, files: parserFilesForUrl(url) });
    assert.equal(requests[0].files.length, url.includes("webnovel.com") ? 3 : 2);
    assert.equal(requests[1].target.tabId, 23);
  }
});

test("every site folder on disk is in the site registry", async () => {
  const folders = (await readdir(new URL("../src/sites/", import.meta.url), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(SITES.map((site) => site.id).sort(), folders.sort());
});

test("manifest offers a save shortcut and the context-menu permission it needs", () => {
  assert.equal(manifest.commands["save-chapter"].suggested_key.default, "Alt+Shift+S");
  assert.ok(manifest.commands["save-chapter"].description);
  assert.ok(manifest.permissions.includes("contextMenus"));
});
