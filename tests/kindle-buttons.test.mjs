import test from "node:test";
import assert from "node:assert/strict";
import { details, shelf } from "../server/kindle/views.js";
import { SITES } from "../src/sites/index.js";

function render(url, sourceSite) {
  const record = { id: "one", sourceSite, lastReadChapterUrl: url, chapterHistory: [] };
  const book = { ...record, title: "Book", status: "active", continueFrom: record, group: [record], linked: [] };
  const filters = { page: 1, sort: "updated", status: "all", q: "" };
  const model = { book, filters, items: [book], pages: 1, count: 1, total: 1 };
  return [shelf(model, {}), details(model, {}, { state: {} }, {})];
}

test("Kindle shelf and saved-page buttons follow the destination's site flag", () => {
  for (const site of SITES) {
    for (const host of site.hosts) {
      const url = "https://" + host + "/book/1";
      const [list, detail] = render(url, "Saved source");
      for (const html of [list, detail]) {
        assert.equal(html.includes("Not compatible"), site.kindleCompatible === false, host);
        assert.equal(html.includes('href="' + url + '"'), site.kindleCompatible !== false, host);
      }
      assert.match(list, /book=one/);
      assert.match(detail, /Save bookmark/);
    }
  }
});

test("Kindle checks the actual host, even for a renamed or edited bookmark", () => {
  const [list, detail] = render("https://CHIKARI.moe/novels/book/2", "Other");
  assert.match(list, /Not compatible/);
  assert.doesNotMatch(list, /Open ↗/);
  assert.doesNotMatch(detail, /Open saved page/);
  const [other, otherDetail] = render("https://chikari.moe.example.org/book", "Chikari");
  assert.match(other, /Open ↗/);
  assert.match(otherDetail, /Open saved page ↗/);
  assert.match(render("javascript:alert(1)", "Chikari")[0], /Link unavailable/);
});

test("confirmed Paperwhite failures retain bookmark editing on both Kindle surfaces", () => {
  for (const id of ["chikari", "konkon", "borntobenovel", "wtrlab"]) {
    const site = SITES.find((item) => item.id === id);
    assert.equal(site.kindleCompatible, false, id);
    const [list, detail] = render("https://" + site.hosts[0] + "/book/1", site.name);
    assert.match(list, /Not compatible/);
    assert.match(detail, /Not compatible/);
    assert.match(detail, /Save bookmark/);
  }
});
