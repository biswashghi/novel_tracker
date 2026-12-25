import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { compareWithBase, readRegistry } from "../scripts/check-api-compatibility.mjs";

const registryText = await readFile(new URL("../docs/api-versions.json", import.meta.url), "utf8");

for (const status of ["current", "supported", "retired"]) {
  test(`API policy protects routes on a ${status} version`, () => {
    const base = readRegistry(registryText, "base");
    base.versions.v1.status = status;
    const current = structuredClone(base);
    current.versions.v1.routes.shift();
    assert.throws(() => compareWithBase(current, base, "protected main"), /removed compatible route/);
  });
}

for (const { status, error, name } of [
  { name: "retirement without evidence", status: "retired", error: /needs retirement evidence/ },
  { name: "the deprecated holding state", status: "deprecated", error: /invalid status for v1/ }
]) {
  test(`API policy rejects ${name}`, () => {
    const current = JSON.parse(registryText);
    current.current = "v2";
    current.versions.v1.status = status;
    current.versions.v2 = {
      status: "current",
      introducedInClient: "2.0.0",
      routes: ["GET /v2/sync"],
      retirement: null
    };
    assert.throws(() => readRegistry(JSON.stringify(current), "candidate"), error);
  });
}

test("API policy requires a supported phase before retirement", () => {
  const base = readRegistry(registryText, "base");
  const current = structuredClone(base);
  current.versions.v1.status = "retired";
  assert.throws(
    () => compareWithBase(current, base, "protected main"),
    /cannot transition from current to retired/
  );
});
