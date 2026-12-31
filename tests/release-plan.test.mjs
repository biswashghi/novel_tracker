import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_NOTES, loadReleasePlan } from "../scripts/release-plan.mjs";

function workspace(files = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "release-plan-"));
  test.after(() => rmSync(base, { recursive: true, force: true }));
  for (const [file, contents] of Object.entries(files)) {
    const full = path.join(base, "docs/release/notes/1.2.0", file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contents);
  }
  return base;
}

const complete = {
  "app-store-ios.txt": "iPhone notes\n",
  "app-store-mac.txt": "Mac notes",
  "firefox.txt": "Firefox notes"
};

test("by default a version is submitted for App Review with its notes", () => {
  const plan = loadReleasePlan("1.2.0", workspace(complete));
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.apple, "app-store");
  assert.equal(plan.screenshots, "changed");
  assert.equal(plan.notes.ios, "iPhone notes");
  assert.equal(plan.notes.chrome, "");
  assert.match(plan.notePaths.mac, /app-store-mac\.txt$/);
});

const testflight = { "release.json": JSON.stringify({ apple: "testflight" }) };
for (const [name, files, expected] of [
  ["App Store requires both Apple notes", { "firefox.txt": "x" }, [/app-store-ios\.txt is missing/, /app-store-mac\.txt is missing/]],
  ["TestFlight requires Firefox notes", testflight, [/firefox\.txt is missing/]],
  ["TestFlight accepts Firefox notes alone", { ...testflight, "firefox.txt": "x" }, []],
  ["iOS notes at the limit", { ...complete, "app-store-ios.txt": "x".repeat(MAX_NOTES) }, []],
  ["iOS notes over the limit", { ...complete, "app-store-ios.txt": "x".repeat(MAX_NOTES + 1) }, [/4001 characters/]]
]) {
  test(name, () => {
    const plan = loadReleasePlan("1.2.0", workspace(files));
    assert.equal(plan.errors.length, expected.length);
    for (const [index, error] of expected.entries()) assert.match(plan.errors[index], error);
    if (files["release.json"]) assert.equal(plan.apple, "testflight");
  });
}

for (const [config, error] of [
  ...["null", "true", "42", "[]", '"text"'].map(value => [value, /JSON object/]),
  ["{ not json", /not valid JSON/],
  ['{"apple":"beta"}', /"apple" must be one of/],
  ['{"chrome":"auto"}', /unknown keys: chrome/],
  ['{"screenshots":"yes"}', /"screenshots" must be true, false or "changed"/]
]) {
  test("release.json rejects " + config, () => {
    const plan = loadReleasePlan("1.2.0", workspace({ ...complete, "release.json": config }));
    assert.match(plan.errors.join(), error);
  });
}

test("a missing notes directory reports every required file", () => {
  const plan = loadReleasePlan("9.9.9", workspace());
  assert.equal(plan.errors.length, 3);
});

test("a browser release can hold both Apple platforms without enabling TestFlight", () => {
  const browser = { "release.json": JSON.stringify({ apple:"hold" }), "firefox.txt":"Notes" };
  const plan = loadReleasePlan("1.2.0",workspace(browser));
  assert.deepEqual(plan.errors,[]);
  assert.equal(plan.apple,"hold");
});
