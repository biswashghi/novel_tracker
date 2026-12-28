import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_NOTES, loadReleasePlan } from "../scripts/release-plan.mjs";

function workspace(files = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "release-plan-"));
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

test("an App Store release without notes is refused, naming every missing file", () => {
  const plan = loadReleasePlan("1.2.0", workspace({ "firefox.txt": "x" }));
  assert.equal(plan.errors.length, 2);
  assert.match(plan.errors[0], /app-store-ios\.txt is missing/);
  assert.match(plan.errors[1], /app-store-mac\.txt is missing/);
});

test("a TestFlight-only version doesn't need App Store notes, but Firefox still does", () => {
  const testflight = workspace({ "release.json": JSON.stringify({ apple: "testflight" }), "firefox.txt": "x" });
  assert.deepEqual(loadReleasePlan("1.2.0", testflight).errors, []);
  assert.equal(loadReleasePlan("1.2.0", testflight).apple, "testflight");

  const noFirefox = workspace({ "release.json": JSON.stringify({ apple: "testflight" }) });
  assert.match(loadReleasePlan("1.2.0", noFirefox).errors.join(), /firefox\.txt is missing/);
});

test("notes over the App Store's limit are refused", () => {
  const plan = loadReleasePlan("1.2.0", workspace({ ...complete, "app-store-ios.txt": "x".repeat(MAX_NOTES + 1) }));
  assert.match(plan.errors.join(), /4001 characters/);
});

test("release.json is validated", () => {
  const bad = (config) => loadReleasePlan("1.2.0", workspace({ ...complete, "release.json": config })).errors.join();
  for (const value of ["null", "true", "42", "[]", `"text"`]) assert.match(bad(value), /JSON object/);
  assert.match(bad("{ not json"), /not valid JSON/);
  assert.match(bad(JSON.stringify({ apple: "beta" })), /"apple" must be one of/);
  assert.match(bad(JSON.stringify({ chrome: "auto" })), /unknown keys: chrome/);
  assert.match(bad(JSON.stringify({ screenshots: "yes" })), /"screenshots" must be true, false or "changed"/);
});

test("with no notes directory at all, every required file is reported", () => {
  const plan = loadReleasePlan("9.9.9", workspace());
  assert.equal(plan.errors.length, 3);
});
