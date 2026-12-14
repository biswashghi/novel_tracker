import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SITES } from "../src/sites/index.js";

test("Safari lists every tracked site once, including sites with multiple hosts", () => {
  const script = fileURLToPath(new URL("../scripts/safari-controller.mjs", import.meta.url));
  const swift = execFileSync(process.execPath, [script], { encoding: "utf8" });
  const names = JSON.parse(swift.match(/private let autoTrackedSites: \[String\] = (.+)/)[1]);
  assert.deepEqual(names, SITES.map((site) => site.name));
  assert.equal(new Set(names).size, names.length);
});
