import { isApiEndpoint } from "../src/lib/api-version.js";
import { HANDOFF } from "../src/lib/sync-protocol.js";
import { issuer as syncIssuer } from "./handoff-policy.mjs";
import { syncVerifier, VerificationUnavailable } from "./sync-access.js";
import { directoryReader } from "./sync-retirement.js";
import { enrollment } from "./sync-offer.js";

const RATE_WINDOW_MS = 60 * 1000;
const RATE_REQUESTS_PER_WINDOW = 120;
const PRUNE_THRESHOLD = 10_000;

export async function registerRequestAuth(app, { database, jwks, issuer, audience, rollout, keys, version, onSyncWrite }) {
  const requestWindows = new Map();
  const readIdentity = rollout?.directory ? await directoryReader(rollout, version) : undefined;
  const verifyAccess = syncVerifier({ database, jwks, issuer, audience, readIdentity }, rollout, keys);
  if (rollout) {
    const offer = await enrollment(database, rollout, issuer, readIdentity);
    app.addHook("onSend", async (request, reply, body) => {
      if (reply.statusCode === 200) {
        if (onSyncWrite && isApiEndpoint("pushMutations", { method: request.method, path: request.routeOptions.url }) && request.verifiedSync?.iss === syncIssuer) onSyncWrite();
        try { await offer(request, reply); }
        catch { request.log.warn("Optional sync offer unavailable"); }
      }
      return body;
    });
  }

  app.addHook("preHandler", async (request, reply) => {
    if (request.url === "/health" || request.url === "/ready") return;
    // Only the explicitly registered HTML routes use web sessions. API routes
    // always require a bearer token, even with a signed-in Kindle cookie.
    if (request.routeOptions.config.kindlePage) return;
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token || (!jwks && !(rollout?.directory && rollout.writes))) return reply.code(401).send({ error: "unauthorized" });
    try {
      const { payload } = await verifyAccess(token, request);
      if (rollout) request.verifiedSync = payload;
      request.userSubject = payload.sub;
      // `provider` is a Keycloak mapper over the `identity_provider` session note
      // (scripts/configure-keycloak.sh). Account deletion needs it to decide
      // whether an Apple grant also has to be revoked, and the raw token is what
      // reads that user's stored broker token.
      request.userProvider = typeof payload.provider === "string" ? payload.provider : "";
      request.userAccessToken = token;
      const now = Date.now();
      const current = requestWindows.get(payload.sub);
      const window = !current || now - current.startedAt >= RATE_WINDOW_MS
        ? { startedAt: now, count: 0 }
        : current;
      window.count += 1;
      requestWindows.set(payload.sub, window);
      if (requestWindows.size > PRUNE_THRESHOLD) {
        for (const [subject, candidate] of requestWindows) {
          if (now - candidate.startedAt >= RATE_WINDOW_MS) requestWindows.delete(subject);
        }
      }
      if (window.count > RATE_REQUESTS_PER_WINDOW) {
        return reply.code(429).send({ error: "rate limit exceeded" });
      }
    } catch (error) {
      // The handler has not run. Only this refusal is safe to retry on a 503.
      if (error instanceof VerificationUnavailable) {
        return reply.header(HANDOFF.retry, HANDOFF.legacyRetry).code(503).send({ error: "unavailable" });
      }
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
}
