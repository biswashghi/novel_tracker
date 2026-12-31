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
  const publicKey = key => createPublicKey(key).export({ type: "spki", format: "pem" });
  if (signer && publicKey(signer) !== publicKey(verify)) throw Error("Sync signing key mismatch");
  const revision = digest(JSON.stringify([operation, cohort, publicKey(verify), releaseMatrix()]));
  return { mode: cohort.mode, subjects: cohort.subjects, pins: cohort.pins, bindings: cohort.bindings,
    verify, signer, revision, operation, writes: operation !== "disabled", enrollment: operation === "enroll" };
}

export function readConfiguration(role = "api") {
  const directory = process.env.NT_SYNC_DIRECTORY;
  if (!directory) return null;
  const read = name => readFileSync(directory + "/" + name, "utf8");
  const manifest = JSON.parse(read("rollout.json"));
  if (manifest.signer || manifest.cohort?.signer) throw Error("Keep the private key separate");
  return configuration(manifest, role === "api" ? read("signer.pem") : undefined);
}
