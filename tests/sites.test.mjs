import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SITES } from "../src/sites/index.js";
import { PARSER_FILES } from "../src/lib/site-parser-files.js";
import { SITE_LAYOUT_FIXTURES } from "./e2e/live/site-layouts.fixtures.js";

// What every site folder must provide, so a new site can't be half-added.
// Adding one is described in src/sites/README.md.

for (const file of PARSER_FILES) await import(`../src/${file}`);
const parsers = new Map(globalThis.NovelTrackerParserCore.getSiteParsers().map((parser) => [parser.id, parser]));
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
const privacy = await readFile(new URL("../docs/privacy-policy.md", import.meta.url), "utf8");

for (const site of SITES) {
  test(`${site.name}: its parser and site definition agree, and it is documented and checked`, () => {
    assert.match(site.id, /^[a-z0-9]+$/);
    assert.ok(site.name);
    for (const host of site.hosts) assert.match(host, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);

    const parser = parsers.get(site.id);
    assert.ok(parser, `sites/${site.id}/parser.js registers a parser with id "${site.id}"`);
    assert.deepEqual(parser.hostnames, site.hosts);

    if (site.newChapters) {
      for (const name of ["feedUrl", "chapterKey", "parse"]) assert.equal(typeof site.newChapters[name], "function", name);
      assert.ok(privacy.replace(/\s+/g, " ").includes(site.name), "the privacy policy names sites checked for new chapters");
    }

    assert.ok(readme.includes(`- ${site.name}\n`), "README lists the site");
    assert.ok(SITE_LAYOUT_FIXTURES.some((layout) => layout.site.startsWith(site.name)), "the nightly layout check covers the site");
  });
}
