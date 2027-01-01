// The feature is off without an explicit deployment. Incoming claims have already
// passed the existing API verifier. The client never supplies a target user.
import { currentBinding } from "./sync-access.js";
import { allImported, validBinding, approvedBindings, supportsHandoff, supportsLogin, digest } from "./sync-rollout.mjs";
import { randomUUID } from "node:crypto";
import { HANDOFF, isVerifier } from "../src/lib/sync-protocol.js";
import { isApiEndpoint } from "../src/lib/api-version.js";
import { origin, keycloak, issuer, client, exchangeAudience, ticketSeconds, minimumValiditySeconds } from "./handoff-policy.mjs";
import { importPKCS8, SignJWT } from "jose";
export { readConfiguration } from "./sync-configuration.mjs";

function supportsRequest(req, config) {
  return isApiEndpoint("pullSync", { method: req.method, path: req.routeOptions.url }) && req.userSubject &&
    supportsHandoff(req.apiClientVersion, req.apiClientPlatform, config);
}

function eligible(claims, source, provider, now) {
  return claims?.iss === source && claims.typ === "Bearer" && claims.azp === "novel-tracker-extension" &&
    claims.sid && (!claims.provider || claims.provider === provider) && claims.exp > now + minimumValiditySeconds;
}

export async function enrollment(database, config, sourceIssuer = keycloak, readIdentity) {
  if (!config?.writes || !config.enrollment) return async () => {};
  const approved = approvedBindings(config);
  const signer = await importPKCS8(config.signer, "ES256");
  return async (req, reply) => {
    if (!supportsRequest(req, config)) return;
    const claims = req.verifiedSync;
    let binding = approved(req.userSubject);
    if (claims?.iss === issuer) {
      if (allImported(config)) binding = req.directoryIdentity;
      if (!binding || binding.local) return;
      if (config.directory && supportsLogin(req.apiClientVersion, req.apiClientPlatform, config)) {
        reply.header("cache-control", "private, no-store");
        reply.header(HANDOFF.offer, HANDOFF.primary);
      }
      if (req.headers[HANDOFF.offer] === HANDOFF.committed) console.info("Sync commit notice received");
      return;
    }
    if (allImported(config)) {
      if (claims?.iss !== sourceIssuer || claims.sub !== req.userSubject) return;
      binding = await readIdentity(req.userSubject, { purpose: "enrollment", revision: config.revision });
      if (binding?.eligible !== true || !validBinding(binding)) return;
    }
    if (!binding) return;
    const { provider } = binding;
    const now = Math.floor(Date.now() / 1000);
    if (!eligible(claims, sourceIssuer, provider, now)) return;
    const challenge = req.headers[HANDOFF.challenge];
    reply.header("cache-control", "private, no-store");
    if (!challenge) {
      reply.header(HANDOFF.offer, HANDOFF.protocol);
      return;
    }
    if (!isVerifier(challenge)) return;
    const upstream = await currentBinding(database, req.userSubject, binding);
    if (!upstream) return;
    const { rows } = await database.query(
      `SELECT 1 FROM offline_user_session us JOIN offline_client_session cs
      ON cs.user_session_id=us.user_session_id AND cs.offline_flag=us.offline_flag
      JOIN client c ON cs.client_id=c.id AND c.realm_id=us.realm_id
      WHERE us.user_id=$1 AND us.user_session_id=$2 AND c.client_id='novel-tracker-extension'
        AND coalesce((SELECT sequence::text FROM sync_states WHERE subject=$1),'0')=$3 LIMIT 1`,
      [req.userSubject, claims.sid, req.query?.cursor],
    );
    if (!rows.length) return;
    const ticket = await new SignJWT({
      provider,
      binding: digest(upstream),
      platform: req.apiClientPlatform,
      version: req.apiClientVersion,
      challenge,
      client_id: client,
    })
      .setProtectedHeader({ alg: "ES256", typ: "nt-sync-exchange+jwt" })
      .setIssuer(origin)
      .setAudience(exchangeAudience)
      .setSubject(req.userSubject)
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(Math.min(claims.exp, now + ticketSeconds))
      .sign(signer);
    reply.header(HANDOFF.ticket, ticket);
  };
}
