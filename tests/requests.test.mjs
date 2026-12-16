import test from "node:test";
import assert from "node:assert/strict";
import { siteRequestUrl } from "../src/lib/requests.js";

test("a site request names only the site, never the chapter being read", () => {
  const url = new URL(siteRequestUrl("https://www.example.com/novel/secret-title/chapter-12?ref=feed#p4"));
  assert.equal(url.searchParams.get("site"), "example.com");
  assert.doesNotMatch(url.href, /secret-title|chapter-12|ref=feed/);
  assert.equal(new URL(siteRequestUrl("chrome://extensions")).searchParams.get("site"), null);
});
