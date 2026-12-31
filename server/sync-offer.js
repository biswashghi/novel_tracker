// The feature is off without an explicit deployment. Incoming claims have already
// passed the existing API verifier. The client never supplies a target user.
import { currentBinding } from "./sync-access.js";
import { approvedBindings, supportsHandoff, digest } from "./sync-rollout.mjs";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { importPKCS8, SignJWT } from "jose";
const origin = "https://api.novel.bghimire.com";
const audience = origin + "/better-auth/extension/exchange";
const kc = "https://auth.novel.bghimire.com/realms/novel-tracker";
const protocol = "owner-v1";
const challengePattern = /^[\w-]{43}$/;
const ticketLifetimeSeconds = 45;
const minimumValiditySeconds = 5;

const offerHeader = "x-novel-tracker-sync-auth";

export async function enrollment(database, config, sourceIssuer = kc) {
  if (!config?.writes || !config.enrollment) return async () => {};
  const approved = approvedBindings(config);
  const signer = await importPKCS8(config.signer, "ES256");
  return async (req, reply) => {
    if (
      !supportsHandoff(req.apiClientVersion, req.apiClientPlatform) ||
      req.routeOptions.url !== "/v1/sync" ||
      req.method !== "GET" ||
      !req.userSubject
    )
      return;
    const binding = approved(req.userSubject);
    if (!binding) return;
    const { provider } = binding;
    const claims = req.verifiedSync;
    if (claims?.iss === origin + "/better-auth") {
      if (req.headers[offerHeader] === "committed") console.info("Extension confirmed sync session");
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    if (
      claims?.iss !== sourceIssuer ||
      claims.typ !== "Bearer" ||
      claims.azp !== "novel-tracker-extension" ||
      !claims.sid ||
      (claims.provider && claims.provider !== provider) ||
      !(claims.exp > now + minimumValiditySeconds)
    )
      return;
    const challenge = req.headers["x-novel-tracker-challenge"];
    reply.header("cache-control", "private, no-store");
    if (!challenge) {
      reply.header(offerHeader, protocol);
      return;
    }
    if (!challengePattern.test(challenge)) return;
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
      client_id: "novel-tracker-owner",
    })
      .setProtectedHeader({ alg: "ES256", typ: "nt-sync-exchange+jwt" })
      .setIssuer(origin)
      .setAudience(audience)
      .setSubject(req.userSubject)
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(Math.min(claims.exp, now + ticketLifetimeSeconds))
      .sign(signer);
    reply.header("x-novel-tracker-ticket", ticket);
  };
}
export function readConfiguration() {
  if (process.env.NT_MIGRATION !== "approved-v1") return null;
  const config = JSON.parse(readFileSync("/run/nt-pilot/enroll.json", "utf8"));
  return {
    ...config,
    writes: process.env.NT_OWNER_SYNC === "read-write",
    enrollment: process.env.NT_SYNC_INVITES === "enabled",
  };
}
