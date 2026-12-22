import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/freewebnovelnet/site.js";
import fixture from "./reader.js";

import assert from "node:assert/strict";
import test from "node:test";
import body from "./source.js";

checkSerial(site, fixture, "#chapter-content", {});

test("FreeWebNovel only reports the latest box in reading order", () => {
  const source = site.newChapters;
  const feed = source.publicUrl("test-book");
  const mixed = body.replace("</ul>", `
    <a class="con" href="https://example.com/test-book/chapter-3.html">Other host</a>
    <a class="con" href="/other/chapter-3.html">Recommendation</a>
    <a class="con" href="/test-book/chapter-1.html">Duplicate</a></ul>`);
  assert.deepEqual(source.parse(mixed, feed).map(item => item.key), ["chapter-1", "chapter-2"]);
  assert.deepEqual(source.parse(body.replace("latest-chapter", "archive"), feed), []);
});
