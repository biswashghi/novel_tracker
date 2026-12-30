import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUrl } from "../src/lib/novel-matching.js";

for (const [input, expected] of [
  ["javascript:alert(1)", ""],
  ["data:text/html,unsafe", ""],
  ["https://example.test/chapter#section", "https://example.test/chapter"]
]) {
  test("stored URL normalization — " + input, () => assert.equal(normalizeUrl(input), expected));
}
