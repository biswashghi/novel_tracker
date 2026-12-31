import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { API_ROUTES, API_VERSION, API_CONTRACTS } from "../src/lib/api-version.js";
import { approvedBindings } from "./sync-rollout.mjs";

import { issuer, client, accessPolicy } from "./handoff-policy.mjs";
export class VerificationUnavailable extends Error {}

async function dependency(operation) {
  try {
    return await operation();
  } catch {
    throw new VerificationUnavailable();
  }
}

const jwksTimeoutMs = 3000;

function requireAccess(ok) {
  if (!ok) throw Error("Sync access denied");
}

// Both enrollment and actual sync depend on the current upstream account.
// This also stops already issued tokens if the identity is disabled or relinked.
export async function currentBinding(database, subject, binding) {
  const { rows } = await database.query(
    `SELECT f.federated_user_id AS upstream
    FROM user_entity u JOIN realm r ON r.id=u.realm_id
    JOIN federated_identity f ON f.user_id=u.id AND f.realm_id=r.id
    WHERE u.id=$1 AND r.name='novel-tracker' AND u.enabled AND u.email_verified
      AND f.identity_provider=$2 AND u.service_account_client_link IS NULL
      AND encode(sha256(convert_to(jsonb_build_array(f.identity_provider,u.id,f.federated_user_id)::text,'UTF8')),'hex')=$3
      AND (SELECT count(*) FROM federated_identity WHERE user_id=u.id)=1
      AND NOT EXISTS(SELECT FROM account_deletions d WHERE d.subject_digest=sha256(convert_to(u.id,'UTF8')) AND d.expires_at>now())`,
    [subject, binding.provider, binding.pin],
  );
  return rows.length === 1 ? rows[0].upstream : undefined;
}

export function syncVerifier({ database, jwks, issuer: legacy, audience: legacyAudience }, config, keys) {
  const original = (token) => jwtVerify(token, jwks, { issuer: legacy, audience: legacyAudience });
  if (!config || config.operation === "disabled") return original;
  const approved = approvedBindings(config);
  const signingKeys = keys ?? createRemoteJWKSet(new URL(issuer + "/jwks"), { timeoutDuration: jwksTimeoutMs });
  return async (token, request) => {
    if (decodeJwt(token).iss !== issuer) return original(token);
    const path = request.routeOptions.url;
    const extensionAction = config.interactive && config.mode === "owner-v1" && config.writes &&
      Object.values(API_CONTRACTS[API_VERSION].endpoints).some(route => route.path === path && route.method === request.method);
    requireAccess(extensionAction ||
      (path === API_ROUTES.pullSync && request.method === "GET") ||
        (config.writes === true && path === API_ROUTES.pushMutations && request.method === "POST"),
    );
    const resolve = typeof signingKeys === "function"
      ? (...args) => dependency(() => signingKeys(...args)) : signingKeys;
    const verified = await jwtVerify(token, resolve, accessPolicy);
    const { sub, sid, client_id } = verified.payload;
    const binding = approved(sub);
    requireAccess(binding && client_id === client && typeof sid === "string" && sid);
    requireAccess(await dependency(() => currentBinding(database, sub, binding)));
    // Provider is authoritative from the approved, rechecked upstream link.
    verified.payload.provider = binding.provider;
    return verified;
  };
}
