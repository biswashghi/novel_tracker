import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { API_ROUTES, API_VERSION, API_CONTRACTS } from "../src/lib/api-version.js";
import { allImported, approvedBindings, validBinding } from "./sync-rollout.mjs";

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

// Only legacy exchanges and the original pilot depend on the old realm.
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

// Deny access immediately, including while an issuer retirement retries.
export async function accountAvailable(database, subject) {
  const blocked = await database.query(`SELECT 1 FROM account_deletions
    WHERE subject_digest=sha256(convert_to($1,'UTF8')) AND expires_at>now()
    UNION ALL SELECT 1 FROM sync_retirements WHERE subject_digest=sha256(convert_to($1,'UTF8'))`, [subject]);
  return blocked.rows.length === 0;
}

export function syncVerifier({ database, jwks, issuer: legacy, audience: legacyAudience, readIdentity }, config, keys) {
  const original = (token) => {
    requireAccess(jwks && legacy && legacyAudience);
    return jwtVerify(token, jwks, { issuer: legacy, audience: legacyAudience });
  };
  if (!config || config.operation === "disabled") return original;
  const approved = approvedBindings(config);
  const signingKeys = keys ?? createRemoteJWKSet(new URL(issuer + "/jwks"), { timeoutDuration: jwksTimeoutMs });
  return async (token, request) => {
    if (decodeJwt(token).iss !== issuer) return original(token);
    const path = request.routeOptions.url;
    const extensionAction = config.interactive && config.writes &&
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
    requireAccess(client_id === client && typeof sid === "string" && sid && typeof sub === "string" && sub);
    if (config.directory) {
      const entry = await dependency(() => readIdentity(sub, { sid, revision: config.revision }));
      requireAccess(entry.active === true && validBinding(entry));
      if (entry.local === true) {
        requireAccess(!binding && sub.startsWith("ba-"));
      } else {
        requireAccess(entry.local === false && !sub.startsWith("ba-"));
        if (!allImported(config)) requireAccess(binding && entry.pin === binding.pin && entry.provider === binding.provider);
      }
      requireAccess(await dependency(() => accountAvailable(database, sub)));
      request.directoryIdentity = entry;
      verified.payload.provider = entry.provider;
    } else {
      requireAccess(binding && await dependency(() => currentBinding(database, sub, binding)));
      verified.payload.provider = binding.provider;
    }
    return verified;
  };
}
