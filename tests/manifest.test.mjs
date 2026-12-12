import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PARSER_FILES } from "../src/lib/site-parser-files.js";
import { SITES, siteMatchPatterns, withSiteEntries } from "../src/sites/index.js";

const manifest = withSiteEntries(JSON.parse(await readFile(new URL("../src/manifest.json", import.meta.url), "utf8")));

test("manifest limits automatic host access to supported novel sites", () => {
  const patterns = siteMatchPatterns();
  assert.deepEqual(manifest.host_permissions, [...patterns, "https://api.novel.bghimire.com/*", "https://auth.novel.bghimire.com/*"]);
  assert.deepEqual(manifest.content_scripts[0].matches, patterns);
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
  assert.deepEqual(manifest.content_scripts[0].js, [...PARSER_FILES, "content-script.js"]);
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
