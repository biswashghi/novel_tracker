import { APPLE_PLATFORMS, SYNC_PLATFORMS } from "../src/lib/sync-protocol.js";
import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { allImported, approvedBindings, digest, releaseMatrix } from "./sync-rollout.mjs";

export function configuration(manifest, signer) {
  const { operation, cohort, verify } = manifest;
  if (!["disabled", "verify-only", "enroll"].includes(operation) || !cohort || !verify) {
    throw Error("Invalid sync deployment");
  }
  if (!verify.startsWith("-----BEGIN PUBLIC KEY-----") || verify.includes("PRIVATE KEY")) {
    throw Error("Expected public verification key");
  }
  approvedBindings(cohort);
  const enrollmentPlatforms = manifest.enrollmentPlatforms ?? SYNC_PLATFORMS;
  if (!Array.isArray(enrollmentPlatforms) || !enrollmentPlatforms.every(p => SYNC_PLATFORMS.includes(p))) {
    throw Error("Unknown enrollment platform");
  }
  const interactive = manifest.interactive === true;
  // Broader login requires explicit browser selection and an authoritative,
  // reviewed Better Auth directory. Existing pilot manifests remain unchanged.
  const directory = manifest.directory === true;
  if (allImported(cohort) && (!directory || Object.keys(cohort).length !== 1)) {
    throw Error("Imported identities require a directory without a second allowlist");
  }
  // Safari and its containing app share one primary Keychain session.
  if (directory && ((!allImported(cohort) && cohort.mode !== "approved-v1") || !interactive ||
      !manifest.enrollmentPlatforms || !enrollmentPlatforms.length ||
      (enrollmentPlatforms.some(p => APPLE_PLATFORMS.includes(p)) &&
        !APPLE_PLATFORMS.every(p => enrollmentPlatforms.includes(p))))) {
    throw Error("Directory login requires reviewed browser enrollment");
  }
  if (interactive && cohort.mode !== "owner-v1" && !directory) throw Error("Missing authoritative directory");
  const registration = manifest.registration;
  if (registration !== undefined && (!directory || registration?.legacyCreationStopped !== true ||
      !Array.isArray(registration.reserved) || !registration.reserved.every(hash => /^[a-f0-9]{64}$/.test(hash)))) {
    throw Error("Registration requires a reconciled legacy inventory");
  }
  const publicKey = key => createPublicKey(key).export({ type: "spki", format: "pem" });
  if (signer && publicKey(signer) !== publicKey(verify)) throw Error("Sync signing key mismatch");
  const settings = [operation, cohort, publicKey(verify), releaseMatrix(), interactive, enrollmentPlatforms];
  if (directory) settings.push(directory, registration);
  const revision = digest(JSON.stringify(settings));
  return { mode: cohort.mode, subjects: cohort.subjects, pins: cohort.pins, bindings: cohort.bindings,
    verify, signer, revision, operation, interactive, directory, registration, enrollmentPlatforms, writes: operation !== "disabled", enrollment: operation === "enroll" };
}

export function readConfiguration(role = "api") {
  const directory = process.env.NT_SYNC_DIRECTORY;
  if (!directory) return null;
  const read = name => readFileSync(directory + "/" + name, "utf8");
  const manifest = JSON.parse(read("rollout.json"));
  if (manifest.signer || manifest.cohort?.signer) throw Error("Keep the private key separate");
  return configuration(manifest, role === "api" ? read("signer.pem") : undefined);
}
