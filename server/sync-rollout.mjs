import { SYNC_PLATFORMS, SYNC_PROVIDERS } from "../src/lib/sync-protocol.js";
import { createHash } from "node:crypto";

// Newest first. Later releases inherit an entry, because stores publish them
// without waiting for a server deployment. PR and prerelease builds never match.
const releases = [
  { since: "1.8.3", platforms: SYNC_PLATFORMS, interactive: true },
  { since: "1.8.2", platforms: ["chrome"], interactive: false },
];
export const releaseMatrix = () => releases;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function releaseFor(version) {
  const parts = stableVersion.exec(version)?.slice(1).map(Number);
  return parts && releases.find(({ since }) => {
    const first = since.split(".").map(Number);
    const at = parts.findIndex((part, i) => part !== first[i]);
    return at < 0 || parts[at] > first[at];
  });
}
// A deployment can narrow new enrollment without invalidating existing grants.
export const supportsHandoff = (version, platform, config) =>
  releaseFor(version)?.platforms.includes(platform) === true &&
  (config?.enrollmentPlatforms ?? SYNC_PLATFORMS).includes(platform);
export const supportsLogin = (version, platform, config) =>
  supportsHandoff(version, platform, config) && releaseFor(version).interactive;
export const digest = (value, encoding = "hex") => createHash("sha256").update(value).digest(encoding);
const validDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const providerSupported = (provider) => SYNC_PROVIDERS.includes(provider);

export function bindingFor({ subject, provider, upstream }) {
  if (!providerSupported(provider) || ![subject, upstream].every((s) => typeof s === "string" && s.trim())) {
    throw Error("Missing provider identity");
  }
  // Same canonical tuple as PostgreSQL jsonb_build_array(...)::text.
  const tuple = [provider, subject, upstream].map((item) => JSON.stringify(item)).join(", ");
  return { provider, subjectHash: digest(subject), pin: digest("[" + tuple + "]") };
}

// Directory-wide enrollment trusts the reviewed import ledger. Never treat an
// empty list, an unknown mode or an arbitrary Better Auth row as an approval.
export const allImported = config => config?.mode === "imported-v1";
export const validBinding = entry => providerSupported(entry?.provider) && validDigest(entry?.pin);

// The original Chrome pilot remains readable without changing its secrets.
export function approvedBindings(config) {
  const approved = new Map();
  const pins = new Set();
  let entries;
  if (config?.mode === "owner-v1") {
    entries = SYNC_PROVIDERS.map((provider) => ({
      provider,
      subjectHash: config.subjects?.[provider],
      pin: config.pins?.[provider],
    }));
  } else if (config?.mode === "approved-v1") {
    entries = config.bindings;
  } else if (!config || allImported(config)) {
    entries = [];
  }
  if (!Array.isArray(entries)) throw Error("Invalid rollout mode");
  for (const binding of entries) {
    const { provider, subjectHash, pin } = binding;
    if (
      !validBinding(binding) ||
      !validDigest(subjectHash) ||
      approved.has(subjectHash) ||
      pins.has(pin)
    )
      throw Error("Invalid or duplicate binding");
    approved.set(subjectHash, Object.freeze({ provider, pin }));
    pins.add(pin);
  }
  return (subject) => (typeof subject === "string" && subject ? approved.get(digest(subject)) : undefined);
}

export const providerKey = (provider, upstream) => digest(JSON.stringify([provider, upstream]));
export const emailKey = email => digest(email.trim().toLowerCase());

// Import approval also covers fields written only on first creation.
// A changed source requires a fresh review, never a silent overwrite.
export function importPlan(entries) {
  const bindings = entries.map(entry => {
    const { email, created } = entry;
    if (!email || email !== email.trim().toLowerCase() || !email.includes("@") ||
        !Number.isSafeInteger(Number(created)) || Number(created) <= 0) throw Error("Invalid identity");
    return { ...bindingFor(entry), profile: digest(JSON.stringify([email, Number(created)])) };
  });
  const plan = { mode: "approved-v1", bindings };
  approvedBindings(plan);
  for (const key of [entry => entry.email, entry => JSON.stringify([entry.provider, entry.upstream])]) {
    if (new Set(entries.map(key)).size !== entries.length) throw Error("Duplicate identity");
  }
  return plan;
}
