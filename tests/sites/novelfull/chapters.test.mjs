import assert from "node:assert/strict";
import test from "node:test";
import { CHECK_INTERVAL_MS, checkNewChapters, newChapters } from "../../../src/lib/new-chapters.js";
import site from "../../../src/sites/novelfull/site.js";
import source from "./source.js";

test("NovelFull lists only this book's recent chapters in reading order", () => {
  const { publicUrl, parse } = site.newChapters;
  const url = publicUrl("test-book");
  assert.equal(url, "https://novelfull.net/test-book.html");
  assert.equal(publicUrl("../other"), "");
  const mixed = source.replace("</ul>", `
    <li><a href="/another-book/chapter-5.html" class="con">Other book</a></li>
    <li><a href="https://example.org/test-book/chapter-6.html" class="con">Off site</a></li>
    <li><a href="/test-book/chapter-1.html" class="con">Duplicate</a></li></ul>`);
  assert.deepEqual(parse(mixed, url).map(({ key, label }) => [key, label]), [
    ["chapter-1", "Chapter 1"], ["chapter-2", "Chapter 2"]
  ]);
  assert.deepEqual(parse(source.replace("latest-chapter", "archive"), url), []);
  assert.deepEqual(parse("<title>Just a moment...</title>", url), []);
});

test("NovelFull keeps the last good update when a later check is blocked", async () => {
  const book = {
    id: "book",
    novelHomeUrl: "https://novelfull.net/test-book.html",
    lastReadChapterUrl: "https://novelfull.net/test-book/chapter-1.html"
  };
  const novels = [book];
  const cache = await checkNewChapters({ novels, fetchImpl: () => new Response(source) });
  const now = cache.novels.book.checkedAt + CHECK_INTERVAL_MS;
  const blocked = await checkNewChapters({ novels, cache, now, fetchImpl: () => new Response("", { status: 403 }) });
  assert.ok(blocked.hosts["novelfull.net"].retryAt > now);
  const update = newChapters(book, blocked.novels.book);
  assert.equal(update.count, 1);
  assert.equal(update.next.url, "https://novelfull.net/test-book/chapter-2.html");
});
