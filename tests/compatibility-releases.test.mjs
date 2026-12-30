import test from "node:test";
import assert from "node:assert/strict";
import { matrix, releaseMatrix, releaseSources, releaseWindow } from "./fixtures/compatibility/releases.js";

for (const [name, tags, expected] of [
  ["numeric major, minor and patch ordering", ["v1.10.2", "v1.9.9", "v2.0.0", "v1.10.11"], ["v2.0.0", "v1.10.11", "v1.10.2"]],
  ["deduplicated short history", ["v1.0.0", "v1.0.0"], ["v1.0.0"]],
  ["prerelease, build and malformed tags", ["v1.2.3-rc1", "v1.2.3+4", "v01.2.3", "v1.2.3.4", "v1.2", "1.0.0"], []]
]) {
  test("release selection — " + name, () => assert.deepEqual(releaseWindow(tags), expected));
}

test("only published tags merged into the base rotate the five PR pairs", () => {
  const tags = ["v1.1.0", "v1.2.0", "v1.3.0"];
  const run = (...args) => {
    if (args[0] === "rev-parse") return "false";
    assert.deepEqual(args, ["tag", "--merged", "base", "--list", "v*"]);
    return tags.join("\n");
  };
  assert.deepEqual(releaseMatrix("base", run), [
    ["current", "current"], ["v1.3.0", "current"], ["v1.2.0", "current"],
    ["v1.1.0", "current"], ["current", "v1.3.0"]
  ]);
  tags.push("v2.0.0");
  assert.deepEqual(releaseMatrix("base", run), [
    ["current", "current"], ["v2.0.0", "current"], ["v1.3.0", "current"],
    ["v1.2.0", "current"], ["current", "v2.0.0"]
  ]);
});

for (const [name, action, error] of [
  ["shallow history", () => releaseMatrix("base", () => "true"), /full Git history/],
  ["missing tags", () => matrix([]), /No stable release/],
  ["partial checkout", () => releaseMatrix("base", cmd => cmd === "tag" ? "v1.0.0" : "false"), /three published/],
  ["non-release reference", () => releaseSources(() => {})("HEAD"), /Invalid release/]
]) test("release selection rejects " + name, () => assert.throws(action, error));
