import assert from "node:assert/strict";
import test from "node:test";
import { createRoot, extractPageMetadataFromRoot } from "./parser-harness.js";

export function checkSerial(site, fixture, reader, selectors) {
  test(site.name + " requires readable chapter content", () => {
    const origin = "https://" + site.hosts[0];
    const url = origin + fixture.path.replaceAll("{n}", "2");
    const parse = (body) => extractPageMetadataFromRoot(createRoot({
      selectors: { ...selectors, [reader]: body, ".chapter-title": "Chapter 2" }
    }), url);
    const pending = parse("Loading...");
    assert.equal(pending.autoProgressReady, false);
    assert.notEqual(pending.isChapterPage, false);
    assert.equal(parse("").autoProgressReady, false);
    assert.equal(parse("Confirm you're human to continue reading").isChapterPage, false);
    const chapter = parse("Example paragraph");
    assert.equal(chapter.isChapterPage, true);
    assert.equal(chapter.title, fixture.title || "Test Book");
    assert.equal(chapter.novelHomeUrl, origin + fixture.home);
    assert.equal(chapter.lastReadChapterLabel, "Chapter 2");
  });
}
