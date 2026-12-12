import test from "node:test";
import assert from "node:assert/strict";

await import("../src/lib/parser-core.js");
const core = globalThis.NovelTrackerParserCore;

const root = (selectors, title = "") => ({
  title,
  querySelector(selector) {
    if (selector === "a[broken") throw new SyntaxError("not a selector");
    return selector in selectors ? { textContent: selectors[selector], href: selectors[selector], src: selectors[selector] } : null;
  }
});

function parse(rules, url, selectors, extra = {}) {
  core.registerRuleSet(rules);
  const parser = core.getSiteParsers().find((candidate) => candidate.id === rules.id);
  const parsed = new URL(url);
  return parser.parse({ root: root(selectors, extra.title), hostname: parsed.hostname, segments: parsed.pathname.split("/").filter(Boolean), url: parsed, ogImage: "", ogTitle: "", core });
}

test("a rule set reads fields in order, from the path and the page", () => {
  const rules = {
    id: "example",
    hostnames: ["example.test"],
    path: { anchor: "series", min: 3, captures: { id: 1, chapter: -1 } },
    fields: {
      title: [{ text: [".missing", ".title"] }, { slug: "id" }],
      novelHomeUrl: [{ path: "/series/{id}" }],
      lastReadChapterLabel: [{ text: [".chapter"] }, { slug: "chapter", dropSuffix: ".html" }]
    }
  };
  assert.deepEqual(parse(rules, "https://example.test/x/series/my-novel/chapter-3.html?ref=1", { ".title": "My Novel" }), {
    title: "My Novel",
    novelHomeUrl: "https://example.test/series/my-novel",
    lastReadChapterLabel: "Chapter 3",
    coverImageUrl: ""
  });
  assert.equal(parse(rules, "https://example.test/series/my-novel", {}), null, "too few segments after the anchor");
});

test("a rule set never throws on what it doesn't understand", () => {
  const rules = {
    id: "tolerant",
    hostnames: ["example.test"],
    fields: {
      title: [{ script: "alert(1)" }, { link: "a[broken" }, { text: "not-a-list" }, { path: "/{unknown}" }, { slug: "nothing" }],
      lastReadChapterLabel: [{ text: [".chapter"], useful: true }]
    }
  };
  assert.deepEqual(parse(rules, "https://example.test/a", { ".chapter": "example.test" }), {
    title: "", novelHomeUrl: "", lastReadChapterLabel: "", coverImageUrl: ""
  });
  assert.throws(() => core.registerRuleSet({ id: "no-hosts", fields: {} }));
});
