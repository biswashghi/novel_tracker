import test from "node:test";
import assert from "node:assert/strict";
import { coverPage } from "../src/lib/home-cover.js";
import { SITES } from "../src/sites/index.js";

test("home cover lookups only accept supported public book paths", async () => {
  for (const site of SITES.filter((site) => site.homeCover)) {
    const fixtures = (await import(`./sites/${site.id}/live.js`)).default;
    const { url, novelHomeUrl } = fixtures[0].novels[0];
    const lookup = (home) => coverPage({ novelHomeUrl: home, lastReadChapterUrl: url });
    assert.equal(lookup(novelHomeUrl + "?secret=1#page").url, novelHomeUrl, site.id);
    assert.equal(lookup(url), null);
    assert.equal(lookup(novelHomeUrl.replace("https:", "http:")), null);
    assert.equal(lookup(novelHomeUrl.replace("https://", "https://user@")), null);
    assert.equal(lookup("https://example.org/"), null);
  }
  const novelHomeUrl = "https://www.royalroad.com/fiction/123/name";
  assert.equal(coverPage({ novelHomeUrl, lastReadChapterUrl: novelHomeUrl.replace("123", "456") + "/chapter/77" }), null);
});
