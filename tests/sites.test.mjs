import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { SITES, siteParserFiles } from "../src/sites/index.js";
import { SITE_LAYOUT_FIXTURES } from "./e2e/live/site-layouts.fixtures.js";

// What every site folder must provide, so a new site can't be half-added.
// Adding one is described in src/sites/README.md.

for (const file of siteParserFiles()) await import(`../src/${file}`);
const parsers = new Map(globalThis.NovelTrackerParserCore.getSiteParsers().map((parser) => [parser.id, parser]));
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
const privacy = await readFile(new URL("../docs/privacy-policy.md", import.meta.url), "utf8");

test("every registered site has its own test folder and no stale test sites remain", async () => {
  const folders = (await readdir(new URL("./sites/", import.meta.url), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(folders.sort(), SITES.map((site) => site.id).sort());
});

for (const site of SITES) {
  test(`${site.name}: adapter files and fixture files agree`, async () => {
    const files = await readdir(new URL(`./sites/${site.id}/`, import.meta.url));
    for (const name of ["parser.test.mjs", "reader.js", "live.js"]) assert.ok(files.includes(name), name);
    assert.equal(files.includes("source.js"), site.backend.enabled);
    assert.equal(Boolean(site.newChapters), site.backend.enabled);
  });
  test(`${site.name}: its parser and site definition agree, and it is documented and checked`, () => {
    assert.match(site.id, /^[a-z0-9]+$/);
    assert.ok(site.name);
    assert.ok(site.kindleReader === false || typeof site.kindleReader?.enabled === "boolean",
      "Declare reader support or explicitly exclude this site from text extraction");
    for (const host of site.hosts) assert.match(host, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);

    const parser = parsers.get(site.id);
    assert.ok(parser, `sites/${site.id}/parser.js registers a parser with id "${site.id}"`);
    assert.deepEqual(parser.hostnames, site.hosts);

    if (site.newChapters) {
      const source = site.newChapters;
      const sample = SITE_LAYOUT_FIXTURES.find((layout) => layout.site === site.name).novels[0];
      const url = new URL(source.publicUrl(source.workId(sample)));
      assert.equal(url.protocol, "https:");
      assert.ok(site.hosts.includes(url.hostname) || site.hosts.includes(url.hostname.replace(/^www\./, "")) || site.sourceHost === url.hostname);
      assert.equal(source.identity, site.identity);
      assert.equal(typeof source.parse, "function");
      assert.ok(privacy.replace(/\s+/g, " ").includes(site.name), "the privacy policy names sites checked for new chapters");
    }

    assert.ok(readme.includes(`- ${site.name}\n`), "README lists the site");
    assert.ok(SITE_LAYOUT_FIXTURES.some((layout) => layout.site.startsWith(site.name)), "the nightly layout check covers the site");
  });
}
