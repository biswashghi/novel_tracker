import { createLocalJWKSet } from "jose";
import { startServer } from "../../../server/index.js";
import { configuration } from "../../../server/sync-configuration.mjs";
const { manifest, signer, jwks } = JSON.parse(process.env.TESTCFG);
await startServer({
  host: "127.0.0.1", rollout: configuration(manifest, signer), keys: createLocalJWKSet(jwks),
  // Exercise retirement separately with a loopback-only transport.
  retirementWorker: async () => {},
  onSyncWrite: () => process.send({ event: "verified-write" })
});
