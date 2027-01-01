import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { compareWithBase, readRegistry } from "../scripts/check-api-compatibility.mjs";
import { internalActions, versionedRoutes } from "../deploy/better-auth/versions.mjs";
import { AUTH_API_CONTRACTS } from "../src/lib/api-version.js";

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

for (const { name, change, error } of [
  { name: "removing a sign-in route", change: ({ versions }) => versions.v1.routes.pop(), error: /removed compatible route/ },
  { name: "deleting the sign-in API", change: (_, registry) => { delete registry.auth; }, error: /sign-in API was deleted/ }
]) {
  test(`API policy rejects ${name}`, () => {
    const base = readRegistry(registryText, "base");
    const current = structuredClone(base);
    change(current.auth, current);
    assert.throws(() => compareWithBase(current, base, "protected main"), error);
  });
}

for (const { name, change, error } of [
  { name: "sign-in v2 on an unversioned path", error: /does not belong to v2/,
    change: ({ v2 }) => { v2.routes = ["POST /better-auth/extension/refresh"]; } },
  { name: "retiring sign-in v1 without usage records", error: /until the sign-in service records usage/,
    change: ({ v1 }) => { v1.status = "retired"; } }
]) {
  test(`API policy rejects ${name}`, () => {
    const registry = JSON.parse(registryText);
    const { versions } = registry.auth;
    registry.auth.current = "v2";
    versions.v1.status = "supported";
    versions.v2 = { status: "current", introducedInClient: "2.0.0", routes: ["POST /better-auth/v2/extension/refresh"], retirement: null };
    change(versions);
    assert.throws(() => readRegistry(JSON.stringify(registry), "candidate"), error);
  });
}

for (const { name, change, error } of [
  { name: "a registered route has no handler", change: (v1) => { delete v1.refresh; }, error: /Missing sign-in handler POST \/better-auth\/extension\/refresh/ },
  { name: "a handler is not registered", change: (v1) => { v1.extra = () => {}; }, error: /Unregistered sign-in route v1 extra/ }
]) {
  test(`the sign-in service refuses to start when ${name}`, () => {
    const stubs = (names) => Object.fromEntries(names.map(action => [action, () => {}]));
    const v1 = stubs(Object.keys(AUTH_API_CONTRACTS.v1.endpoints).filter(action => action !== "authorize"));
    assert.ok(versionedRoutes({ v1 }, stubs(internalActions)).size);
    change(v1);
    assert.throws(() => versionedRoutes({ v1 }, stubs(internalActions)), error);
  });
}
