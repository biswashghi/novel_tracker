import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { SITES } from "../src/sites/index.js";
import { newSiteIds } from "../scripts/new-kindle-sites.mjs";

test("only additions to the registry receive a Kindle scan", () => {
  const [a, b, c] = SITES;
  assert.deepEqual(newSiteIds(SITES, SITES), []);
  assert.deepEqual(newSiteIds([a, b], [{ ...b, hosts: ["other.test"] }, a]), []);
  assert.deepEqual(newSiteIds([a, b], [a]), []);
  assert.deepEqual(newSiteIds([a], [b, c, a, b]), [b.id, c.id]);
  assert.deepEqual(newSiteIds(SITES.slice(1), SITES), [a.id]);
});

test("the push job compares the pre-push registry and restricts each scan to one new site", async () => {
  const workflow = await readFile(new URL("../.github/workflows/live-site-check.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:\s+branches: \[main\]/);
  assert.match(workflow, /ref: \$\{\{ github.event.before \}\}/);
  assert.match(workflow, /github.event_name == 'push' && github.run_attempt == 1/);
  assert.match(workflow, /node scripts\/new-kindle-sites.mjs/);
  assert.match(workflow, /npm run scan:kindle -- "\$SITE_ID"/);
  assert.match(workflow, /fail-fast: false/);
});
