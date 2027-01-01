import { API_BASE_URL, AUTH_ISSUER } from "../src/lib/config.js";
import { HANDOFF } from "../src/lib/sync-protocol.js";

export const origin = API_BASE_URL;
export const keycloak = AUTH_ISSUER;
export const issuer = origin + HANDOFF.path;
export const client = HANDOFF.client;
export const exchangeAudience = issuer + HANDOFF.extension + "exchange";
export const kindleAudience = issuer + HANDOFF.extension + "kindle";
export const kindleType = "nt-kindle-pair+jwt";
export const kindleCallback = origin + "/kindle/callback";
export const retirementAudience = issuer + HANDOFF.extension + "retire";
export const directoryAudience = issuer + HANDOFF.extension + "identity";
export const directoryType = "nt-identity-check+jwt";
export const appleAudience = issuer + HANDOFF.extension + "revoke-apple";
export const ticketSeconds = 45;
export const minimumValiditySeconds = 5;
export const accessSeconds = 5 * 60;
// Each refresh starts this again, matching Keycloak's 30-day idle limit.
export const sessionSeconds = 30 * 24 * 60 * 60;
export const refreshRetrySeconds = 60;
export const maxFormBytes = 8192;

export const accessPolicy = Object.freeze({
  issuer, audience: origin, algorithms: ["RS256"], typ: "at+jwt",
  requiredClaims: ["sub", "exp", "iat", "sid", "client_id"], maxTokenAge: accessSeconds
});
