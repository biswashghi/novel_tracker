import { SYNC_PLATFORMS } from "../src/lib/sync-protocol.js";
import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { approvedBindings, digest, releaseMatrix } from "./sync-rollout.mjs";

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
  // Interactive enrollment is independently opt-in and limited to the exact
  // original pair, even if a larger sync cohort is configured in the future.
  const interactive = manifest.interactive === true;
  if (interactive && cohort.mode !== "owner-v1") throw Error("Interactive login requires the pinned owner pair");
  const publicKey = key => createPublicKey(key).export({ type: "spki", format: "pem" });
  if (signer && publicKey(signer) !== publicKey(verify)) throw Error("Sync signing key mismatch");
  const revision = digest(JSON.stringify([operation, cohort, publicKey(verify), releaseMatrix(), interactive, enrollmentPlatforms]));
  return { mode: cohort.mode, subjects: cohort.subjects, pins: cohort.pins, bindings: cohort.bindings,
    verify, signer, revision, operation, interactive, enrollmentPlatforms, writes: operation !== "disabled", enrollment: operation === "enroll" };
}

export function readConfiguration(role = "api") {
  const directory = process.env.NT_SYNC_DIRECTORY;
  if (!directory) return null;
  const read = name => readFileSync(directory + "/" + name, "utf8");
  const manifest = JSON.parse(read("rollout.json"));
  if (manifest.signer || manifest.cohort?.signer) throw Error("Keep the private key separate");
  return configuration(manifest, role === "api" ? read("signer.pem") : undefined);
}
