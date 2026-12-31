import { createLocalJWKSet } from "jose";
import { appleRevoker } from "../../../server/sync-retirement.js";
import { startServer } from "../../../server/index.js";
import { configuration } from "../../../server/sync-configuration.mjs";
const { manifest, signer, jwks } = JSON.parse(process.env.TESTCFG);
await startServer({
  host: "127.0.0.1", rollout: configuration(manifest, signer), keys: createLocalJWKSet(jwks),
  // Exercise retirement separately with a loopback-only transport.
  revokeApple: (config, version) => appleRevoker(config, version,
    (url, init) => fetch("http://127.0.0.1:18894" + new URL(url).pathname, init)),
  retirementWorker: async () => {},
  onSyncWrite: () => process.send({ event: "verified-write" })
});
