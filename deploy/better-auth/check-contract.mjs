// Runs the real handlers, without a database, against the published contract.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { exportSPKI, generateKeyPair } from "jose";
import { apiClientHeaders, AUTH_API_CONTRACTS } from "../../src/lib/api-version.js";
import { HANDOFF } from "../../src/lib/sync-protocol.js";
import { configuration } from "../../server/sync-configuration.mjs";
import { client } from "../../server/handoff-policy.mjs";
import { extensionHandoff } from "./handoff.mjs";

const { publicKey } = await generateKeyPair("ES256", { extractable: true });
const config = configuration({ operation: "verify-only", cohort: { mode: "approved-v1", bindings: [] }, verify: await exportSPKI(publicKey) });
const offline = { connect: async () => { throw Error("offline"); } };
const serve = await extensionHandoff({}, offline, config);

async function call(path, number) {
  const body = new URLSearchParams({ client_id: client, refresh_token: "missing" }).toString();
  const headers = { ...apiClientHeaders({ version: "1.8.3", platform: "chrome" }, number), "content-type": "application/x-www-form-urlencoded" };
  let response;
  await serve(Object.assign(Readable.from([body]), { url: path, method: "POST", headers }),
    (status, text) => { response = { status, ...JSON.parse(text) }; });
  return response;
}

for (const [id, { number, endpoints }] of Object.entries(AUTH_API_CONTRACTS)) {
  const { path } = endpoints.refresh;
  // Reaching the offline database proves the version was accepted.
  assert.deepEqual(await call(path, number), { status: 503, error: "unavailable" }, id + " is registered but refused");
  for (const wrong of ["", "999"]) {
    const refused = await call(path, wrong);
    assert.equal(refused.status, 403);
    assert.notEqual(refused.error, HANDOFF.expired, "An unsupported version must never sign a reader out");
  }
}
console.log("Sign-in service matches its published contract.");
