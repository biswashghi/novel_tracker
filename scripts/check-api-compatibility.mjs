import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { API_CONTRACTS, API_VERSION, API_VERSION_HEADER, AUTH_API_CONTRACTS, AUTH_API_VERSION } from "../src/lib/api-version.js";

const registryPath = "docs/api-versions.json";
const allowedStatuses = new Set(["current", "supported", "retired"]);
const requiredStores = new Set(["chrome", "firefox", "safari-macos", "safari-ios"]);
const allowedTransitions = {
  current: new Set(["current", "supported"]),
  supported: new Set(["supported", "retired"]),
  retired: new Set(["retired"])
};

const syncRoutes = (id) => new RegExp(`^/${id}(?:/[^ ?]+)*$`);
// Sign-in v1 shipped without a version in its paths.
const authRoutes = (id) => id === "v1"
  ? /^\/better-auth\/(?!v[0-9]+(?:\/|$))[^ ?]+$/
  : new RegExp(`^/better-auth/${id}/[^ ?]+$`);

export function readRegistry(text, source) {
  let registry;
  try {
    registry = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} is not valid JSON: ${error.message}`);
  }
  assert.equal(registry.schemaVersion, 1, `${source}: unsupported schemaVersion`);
  validateVersions(registry, source, syncRoutes);
  if (registry.auth) {
    for (const [id, { status }] of Object.entries(registry.auth.versions ?? {})) {
      assert.notEqual(status, "retired", `${source} (auth): ${id} cannot be retired until the sign-in service records usage`);
    }
    validateVersions(registry.auth, `${source} (auth)`, authRoutes);
  }
  return registry;
}

function validateVersions(registry, source, routesFor) {
  assert.equal(typeof registry.current, "string", `${source}: current must be a version id`);
  assert.ok(registry.versions && typeof registry.versions === "object", `${source}: versions are required`);
  assert.ok(registry.versions[registry.current], `${source}: current version is not registered`);
  assert.equal(registry.versions[registry.current].status, "current", `${source}: current version must have current status`);
  assert.equal(
    Object.values(registry.versions).filter((entry) => entry.status === "current").length,
    1,
    `${source}: exactly one API version must be current`
  );

  for (const [id, entry] of Object.entries(registry.versions)) {
    assert.match(id, /^v[1-9][0-9]*$/, `${source}: invalid API version id ${id}`);
    assert.ok(allowedStatuses.has(entry.status), `${source}: invalid status for ${id}`);
    assert.match(entry.introducedInClient, /^[0-9]+\.[0-9]+\.[0-9]+$/, `${source}: ${id} needs its first client version`);
    assert.ok(Array.isArray(entry.routes) && entry.routes.length, `${source}: ${id} must retain its route contract`);
    assert.equal(new Set(entry.routes).size, entry.routes.length, `${source}: ${id} has duplicate routes`);
    for (const route of entry.routes) {
      const [method, routePath, ...extra] = route.split(" ");
      assert.ok(/^(GET|POST|PUT|PATCH|DELETE)$/.test(method) && !extra.length, `${source}: invalid route ${route}`);
      assert.match(routePath || "", routesFor(id), `${source}: ${route} does not belong to ${id}`);
    }
    if (entry.status === "retired") validateRetirement(id, entry.retirement, source);
  }
}

function validDate(value, label) {
  const timestamp = Date.parse(value);
  assert.ok(Number.isFinite(timestamp), `${label} must be an ISO date`);
  return timestamp;
}

function validateRetirement(id, evidence, source) {
  assert.ok(evidence && typeof evidence === "object", `${source}: ${id} needs retirement evidence`);
  assert.equal(evidence.allKnownInstallationsMoved, true, `${source}: ${id} cannot be retired while a known installation uses it`);
  assert.ok(evidence.approvedBy, `${source}: ${id} retirement needs explicit owner approval`);
  const retiredAt = validDate(evidence.retiredAt, `${source}: ${id} retiredAt`);
  const zeroTrafficSince = validDate(evidence.zeroTrafficSince, `${source}: ${id} zeroTrafficSince`);
  assert.ok(retiredAt - zeroTrafficSince >= 7 * 24 * 60 * 60 * 1000, `${source}: ${id} needs seven days of zero observed traffic`);
  assert.match(evidence.evidenceDocument || "", /^docs\/api-retirements\/[a-zA-Z0-9._-]+\.md$/, `${source}: ${id} needs a retirement evidence document`);
  assert.ok(existsSync(evidence.evidenceDocument), `${source}: missing ${evidence.evidenceDocument}`);
  assert.ok(Array.isArray(evidence.storeChecks), `${source}: ${id} needs store rollout checks`);
  const stores = new Set();
  for (const check of evidence.storeChecks) {
    assert.ok(requiredStores.has(check.store), `${source}: ${id} has an unknown store check`);
    assert.equal(check.noKnownActiveClientUsesApi, true, `${source}: ${id} is still used in ${check.store}`);
    const checkedAt = validDate(check.checkedAt, `${source}: ${id} ${check.store} checkedAt`);
    assert.ok(checkedAt <= retiredAt && retiredAt - checkedAt <= 7 * 24 * 60 * 60 * 1000, `${source}: ${id} store checks must be within seven days before retirement`);
    stores.add(check.store);
  }
  assert.deepEqual(stores, requiredStores, `${source}: ${id} must be checked in every store`);
}

function expectedRoutes(contract) {
  return Object.values(contract.endpoints).map((endpoint) => `${endpoint.method} ${endpoint.path}`);
}

export function compareWithBase(current, base, source) {
  compareVersions(current, base);
  if (base.auth) {
    assert.ok(current.auth, "the sign-in API was deleted from the API registry; version records are permanent");
    compareVersions(current.auth, base.auth);
  }
  process.stdout.write(`API compatibility preserved against ${source}.\n`);
}

function compareVersions(current, base) {
  for (const [id, previous] of Object.entries(base.versions)) {
    const next = current.versions[id];
    assert.ok(next, `${id} was deleted from the API registry; version records are permanent`);
    assert.ok(allowedTransitions[previous.status].has(next.status), `${id} cannot transition from ${previous.status} to ${next.status}`);
    assert.equal(next.introducedInClient, previous.introducedInClient, `${id} changed its first client version`);
    const nextRoutes = new Set(next.routes);
    for (const route of previous.routes) {
      assert.ok(nextRoutes.has(route), `${id} removed compatible route ${route}; add a new API major version instead`);
    }
  }
}

function matchCode(registry, contracts, currentVersion, api) {
  assert.equal(registry.current, currentVersion, `${api}: code API version and registry current version differ`);
  for (const [id, contract] of Object.entries(contracts)) {
    assert.ok(registry.versions[id], `${api}: code implements ${id}, but the API registry does not`);
    assert.equal(contract.number, id.slice(1), `${api}: ${id} code contract has the wrong numeric header version`);
    assert.deepEqual(new Set(registry.versions[id].routes), new Set(expectedRoutes(contract)), `${api}: ${id} code routes and registry differ`);
  }
  for (const [id, entry] of Object.entries(registry.versions)) {
    if (entry.status !== "retired") assert.ok(contracts[id], `${api}: ${id} is ${entry.status} but has no code contract`);
  }
}

function matchSafariApp() {
  const account = readFileSync("safari-native/AppAccount.swift", "utf8");
  const http = readFileSync("safari-native/NativeHTTP.swift", "utf8");
  assert.ok(account.includes(`private let apiVersion = "${API_VERSION}"`), "native Safari app API version differs");
  const { number, endpoints } = AUTH_API_CONTRACTS[AUTH_API_VERSION];
  assert.ok(http.includes(`request.setValue("${number}", forHTTPHeaderField: "${API_VERSION_HEADER}")`), "native Safari app sign-in API version differs");
  const actions = [...(account + http).matchAll(/\bcredential(?:Request)?\("([^"]+)"/g)].map(([, action]) => action);
  assert.ok(actions.length, "no native Safari sign-in calls found");
  for (const action of actions) assert.ok(endpoints[action], `native Safari app calls unregistered sign-in route ${action}`);
}

export function main() {
  const current = readRegistry(readFileSync(registryPath, "utf8"), registryPath);
  assert.ok(current.auth, `${registryPath}: the sign-in API is not registered`);
  matchCode(current, API_CONTRACTS, API_VERSION, "sync");
  matchCode(current.auth, AUTH_API_CONTRACTS, AUTH_API_VERSION, "sign-in");
  matchSafariApp();

  const baseArg = process.argv.find((argument) => argument.startsWith("--base-ref="));
  if (baseArg) {
    const baseRef = baseArg.slice("--base-ref=".length);
    assert.match(baseRef, /^[a-zA-Z0-9._/-]+$/, "invalid base ref");
    const result = spawnSync("git", ["show", `${baseRef}:${registryPath}`], { encoding: "utf8" });
    if (result.status === 0) {
      compareWithBase(current, readRegistry(result.stdout, `${baseRef}:${registryPath}`), baseRef);
    } else if (!/does not exist|exists on disk, but not in/.test(result.stderr)) {
      throw new Error(`Could not read API registry from ${baseRef}: ${result.stderr.trim()}`);
    } else {
      process.stdout.write(`No API registry exists on ${baseRef}; validating bootstrap registry only.\n`);
    }
  }

  process.stdout.write(`Sync API ${API_VERSION} and sign-in API ${AUTH_API_VERSION} contracts and lifecycle policy are valid.\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
