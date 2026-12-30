import test from "node:test";
import assert from "node:assert/strict";
import { isSafariExtension } from "../src/lib/extension-api.js";

const apiServing = (base) => ({ runtime: { getURL: (path) => `${base}${path}` } });

for (const [name, api, safari] of [
  ["Safari", apiServing("safari-web-extension://ABC-123/"), true],
  ["Chrome", apiServing("chrome-extension://abcdef/"), false],
  ["Firefox", apiServing("moz-extension://1234/"), false],
  ["absent API", null, false],
  ["missing runtime", {}, false],
  ["invalidated runtime", { runtime: { getURL() { throw new Error("invalidated"); } } }, false]
]) {
  test("Safari detection — " + name, () => assert.equal(isSafariExtension(api), safari));
}
