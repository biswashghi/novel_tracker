import { randomUUID } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";
import { AUTH_API_CONTRACTS, apiClientHeaders } from "../src/lib/api-version.js";
import { HANDOFF } from "../src/lib/sync-protocol.js";
import { client, origin, retirementAudience, appleAudience, directoryAudience, directoryType, kindleAudience, kindleType, ticketSeconds } from "./handoff-policy.mjs";

const pollMs = 15_000;
const batchSize = 10;

export function retirementSender(config, version, send = fetch) {
  return identitySender(config, version, retirementAudience, "nt-sync-retire+jwt", send);
}

export function appleRevoker(config, version, send = fetch) {
  return identitySender(config, version, appleAudience, "nt-apple-revoke+jwt", send);
}

export function directoryReader(config, version, send = fetch) {
  return identitySender(config, version, directoryAudience, directoryType, send);
}

export async function kindleIdentity(config, version, send = fetch) {
  const call = await identitySender(config, version, kindleAudience, kindleType, send, "kindle");
  return (subject, claims) => call(subject, { ...claims, revision: config.revision });
}

async function identitySender(config, version, audience, typ, send, platform = "integration") {
  const key = await importPKCS8(config.signer, "ES256");
  return async (subject, claims = {}) => {
    const ticket = await new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", typ })
      .setIssuer(origin).setAudience(audience).setSubject(subject)
      .setJti(randomUUID()).setIssuedAt().setExpirationTime(ticketSeconds + "s").sign(key);
    const response = await send(audience, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(HANDOFF.requestMs),
      headers: { ...apiClientHeaders({ version, platform }, AUTH_API_CONTRACTS.v1.number),
        "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: client, ticket }).toString()
    });
    const body = response.ok && await response.json();
    if (body.ok !== true) throw Error("Identity service unavailable");
    return body;
  };
}

// Claim before sending. A crash, outage or lost acknowledgement only delays
// delivery. Replays are harmless, including after re-registration.
export async function drainRetirements(database, deliver) {
  const { rows } = await database.query(`UPDATE sync_retirements SET retry_at=now()+interval '2 minutes'
    WHERE subject_digest IN (SELECT subject_digest FROM sync_retirements WHERE retry_at<=now()
      ORDER BY retry_at LIMIT $1 FOR UPDATE SKIP LOCKED)
    RETURNING encode(subject_digest,'hex') AS hash`, [batchSize]);
  const results = await Promise.allSettled(rows.map(async ({ hash }) => {
    await deliver(hash);
    await database.query("DELETE FROM sync_retirements WHERE subject_digest=decode($1,'hex')", [hash]);
  }));
  if (results.some(result => result.status === "rejected")) throw Error("Retirement pending");
}

export async function startRetirements(app, database, config, version) {
  const send = await retirementSender(config, version);
  const run = () => drainRetirements(database, send).catch(() => app.log.warn("Sync identity cleanup pending"));
  const timer = setInterval(run, pollMs);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  void run();
  return run;
}
