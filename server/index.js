import { allImported, digest } from "./sync-rollout.mjs";
import { issuer as betterIssuer } from "./handoff-policy.mjs";
import { appleRevoker, startRetirements, kindleIdentity } from "./sync-retirement.js";
import { deleteSyncData } from "./delete-sync-data.js";
import { renderChapter } from "./kindle/client.js";
import { registerKindle } from "./kindle/index.js";
import { catalogConfig, registerCatalog } from "./chapter-catalog.js";
import { startCatalog } from "./chapter-worker.js";
import Fastify from "fastify";
import { ApiLogController, requestMetrics } from "./request-metrics.js";
import { registerUpload } from "./sync-upload.js";
import { readFile } from "node:fs/promises";
import { createRemoteJWKSet } from "jose";
import { SYNC_PLATFORMS } from "../src/lib/sync-protocol.js";
import { pathToFileURL } from "node:url";
import { registerRequestAuth } from "./request-auth.js";
import { readConfiguration } from "./sync-configuration.mjs";
import pg from "pg";
import { TOMBSTONE_RETENTION_MS } from "../src/lib/sync-core.js";
import { MAX_MUTATION_JSON_BYTES, MAX_MUTATIONS_PER_BATCH, purgeLockedTombstones } from "./sync-push.js";
import { parseSnapshotCursor, snapshotPage } from "./snapshot-pull.js";
import {
  API_CLIENT_PLATFORM_HEADER,
  API_CLIENT_VERSION_HEADER,
  API_CONTRACTS,
  API_VERSION,
  API_VERSION_HEADER
} from "../src/lib/api-version.js";
import { readAppleConfig } from "./apple-client-secret.js";
import {
  deleteIdentityUser, deleteRetainedIdentity,
  readBrokerToken,
  readIdentityAdminConfig,
  revokeAppleToken
} from "./identity-admin.js";
import { databaseProbe } from "./readiness.js";
import { runMigrations } from "./migrations.js";

const SYNC_PAGE_SIZE = 1000;
const PURGE_BATCH_SIZE = 100;
// Log rows and receipts older than this are deleted nightly. A client offline
// longer re-pulls from the state blob, and a re-sent mutation without its
// receipt replays idempotently.
const SYNC_LOG_RETENTION_MS = TOMBSTONE_RETENTION_MS;
const CLIENT_PLATFORMS = new Set([...SYNC_PLATFORMS, "integration", "unknown"]);

function safeClientVersion(value) {
  const normalized = String(value || "unknown").trim().slice(0, 64);
  return /^(?:unknown|[0-9]+(?:\.[0-9]+){1,3}(?:-[a-zA-Z0-9.-]+)?)$/.test(normalized) ? normalized : "invalid";
}

function safeClientPlatform(value) {
  const normalized = String(value || "unknown").trim().slice(0, 32);
  return CLIENT_PLATFORMS.has(normalized) ? normalized : "other";
}

function registerUsage(app, database) {
  app.addHook("onRequest", async (request, reply) => {
    const versionMatch = request.url.match(/^\/(v[1-9][0-9]*)(?:\/|\?|$)/);
    if (!versionMatch || !API_CONTRACTS[versionMatch[1]]) return;
    request.apiVersion = versionMatch[1];
    const apiVersionNumber = request.apiVersion.slice(1);
    request.apiClientVersion = safeClientVersion(request.headers[API_CLIENT_VERSION_HEADER]);
    request.apiClientPlatform = safeClientPlatform(request.headers[API_CLIENT_PLATFORM_HEADER]);
    reply.header(API_VERSION_HEADER, apiVersionNumber);

    const claimedVersion = request.headers[API_VERSION_HEADER];
    if (claimedVersion && claimedVersion !== apiVersionNumber) {
      return reply.code(400).send({ error: "API version header does not match request path" });
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    if (!request.apiVersion) return;
    request.log.info({
      event: "api-client-request",
      apiVersion: request.apiVersion,
      clientVersion: request.apiClientVersion,
      clientPlatform: request.apiClientPlatform,
      ...requestMetrics(request, reply)
    }, "API client request");
    if (!request.userSubject) return;
    try {
      await database.query(
        `INSERT INTO api_client_usage (api_version, client_version, client_platform)
         VALUES ($1, $2, $3)
         ON CONFLICT (api_version, client_version, client_platform)
         DO UPDATE SET last_seen_at = now(), request_count = api_client_usage.request_count + 1`,
        [request.apiVersion, request.apiClientVersion, request.apiClientPlatform]
      );
    } catch (error) {
      request.log.error({ error, event: "api-client-usage-write-failed" }, "Could not record API client usage");
    }
  });
}

// The floor moves in the same transaction as the delete; the pull relies on that.
async function truncateSyncLog(client, subject) {
  const retentionSeconds = SYNC_LOG_RETENTION_MS / 1000;
  const cut = await client.query(
    "SELECT max(sequence) AS sequence FROM sync_mutations WHERE subject = $1 AND created_at < now() - make_interval(secs => $2)",
    [subject, retentionSeconds]
  );
  const cutSequence = cut.rows[0]?.sequence;
  if (cutSequence != null) {
    await client.query("DELETE FROM sync_mutations WHERE subject = $1 AND sequence <= $2", [subject, cutSequence]);
    await client.query(
      "UPDATE sync_states SET log_floor_sequence = GREATEST(log_floor_sequence, $2) WHERE subject = $1",
      [subject, cutSequence]
    );
  }
  await client.query(
    "DELETE FROM sync_mutation_receipts WHERE subject = $1 AND created_at < now() - make_interval(secs => $2)",
    [subject, retentionSeconds]
  );
}

async function purgeExpiredServerTombstones(app, database) {
  await database.query("DELETE FROM kindle_sessions WHERE expires_at <= now()").catch((error) => app.log.error(error));
  await database.query("DELETE FROM account_deletions WHERE expires_at < now()").catch((error) => app.log.error(error));
  // Keyset-paginated by subject: an updated_at cursor would livelock on
  // subjects with nothing to purge (they never move forward). Each chunk
  // takes the SAME per-subject advisory lock the mutation path uses — before
  // any row lock, and in ascending subject order — so a purge chunk can never
  // deadlock against a concurrent push (push = advisory then row, same
  // subject; purge holds no row locks while acquiring advisories).
  let lastSubject = "";
  try {
    for (;;) {
      const client = await database.connect();
      try {
        await client.query("BEGIN");
        const page = await client.query(
          "SELECT subject FROM sync_states WHERE subject > $1 ORDER BY subject LIMIT $2",
          [lastSubject, PURGE_BATCH_SIZE]
        );
        if (!page.rows.length) {
          await client.query("COMMIT");
          return;
        }
        const subjects = page.rows.map((row) => row.subject);
        for (const subject of subjects) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [subject]);
        }
        const rows = await client.query(
          "SELECT subject, state FROM sync_states WHERE subject > $1 AND subject <= $2 ORDER BY subject FOR UPDATE",
          [lastSubject, subjects.at(-1)]
        );
        for (const row of rows.rows) {
          if (await purgeLockedTombstones(client, row.subject, row.state)) {
            await client.query("UPDATE sync_states SET state = $2, updated_at = now() WHERE subject = $1", [row.subject, row.state]);
          }
          await truncateSyncLog(client, row.subject);
        }
        lastSubject = subjects.at(-1);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  } catch (error) {
    app.log.error(error, "Tombstone cleanup failed");
  }
}

function registerLibraryRoutes(app, database) {
  registerUpload(app, database);

  app.get(API_CONTRACTS.v1.endpoints.pullSync.path, async (request) => {
    const snapshot = parseSnapshotCursor(request.query?.cursor);
    if (!snapshot) {
      const cursor = Math.max(0, Number.parseInt(request.query?.cursor || "0", 10) || 0);
      // Read the page, high-water mark and truncation floor in one database
      // snapshot. Otherwise a push between two SELECTs can advance an empty
      // page's cursor past a mutation the reader never received.
      const { rows } = await database.query(
        `SELECT s.sequence AS latest, s.log_floor_sequence, s.state->>'deviceId' AS library_id, page.sequence, page.mutation
         FROM sync_states s
         LEFT JOIN LATERAL (
           SELECT sequence, mutation FROM sync_mutations
           WHERE subject = s.subject AND sequence > $2 ORDER BY sequence LIMIT $3
         ) page ON true
         WHERE s.subject = $1 ORDER BY page.sequence`,
        [request.userSubject, cursor, SYNC_PAGE_SIZE]
      );
      const latestSequence = Number(rows[0]?.latest || 0);
      if (cursor >= Number(rows[0]?.log_floor_sequence || 0)) {
        const pageCursor = Number(rows.at(-1)?.sequence ?? latestSequence);
        return {
          mutations: rows[0]?.sequence == null ? [] : rows.map((row) => row.mutation),
          cursor: String(pageCursor),
          libraryId: rows[0]?.library_id,
          hasMore: pageCursor < latestSequence
        };
      }
    }
    const current = await database.query("SELECT state, sequence FROM sync_states WHERE subject = $1", [request.userSubject]);
    if (!current.rowCount) return { mutations: [], cursor: "0", hasMore: false };
    return snapshotPage(current.rows[0].state, {
      sequence: snapshot ? snapshot.sequence : Number(current.rows[0].sequence),
      afterNovelId: snapshot?.afterNovelId || "",
      pageSize: SYNC_PAGE_SIZE
    });
  });
}

function registerAccountRoutes(app, { database, keycloakRunning, identityAdminConfig, appleConfig, rollout, version, revokeApple, retireNow }) {
  // Erases everything synced to the account while leaving the account itself in
  // place, so the next sync repopulates the server from whatever the device still
  // holds. This is the pre-existing behaviour of `DELETE /v1/account`, split out
  // under its own path now that that route deletes the account for real.
  app.delete(API_CONTRACTS.v1.endpoints.deleteSyncData.path, async (request) => {
    await deleteSyncData(database, request.userSubject);
    return { deleted: true };
  });

  // Deletes the account itself, not just its synced rows (App Store guideline
  // 5.1.1(v) — a disconnect or deactivate is explicitly not enough).
  //
  // The step order is chosen for its failure modes. The identity is removed
  // *last*, so anything that fails before it leaves the reader still signed in
  // and able to retry the whole request. Deleting the Keycloak user first would
  // strand sync rows under a subject that can no longer authenticate to retry,
  // which is the one outcome with no recovery path.
  app.delete(API_CONTRACTS.v1.endpoints.deleteAccount.path, async (request, reply) => {
    const better = request.verifiedSync?.iss === betterIssuer;
    const local = better && rollout?.directory && request.directoryIdentity?.local === true;
    if (!local && keycloakRunning && !identityAdminConfig.configured) {
      // Refuse up front rather than deleting the data and silently leaving the
      // account alive — that half-success is the exact defect being fixed here.
      request.log.error("Account deletion is unavailable: Keycloak admin credentials are not configured");
      return reply.code(503).send({ error: "account deletion is unavailable" });
    }

    if (request.userProvider === "apple" && better) {
      if (rollout.directory && !request.directoryIdentity?.appleToken) {
        return reply.code(409).send({ error: "apple_reauthentication_required" });
      }
      // A Better Auth bearer must never go to the Keycloak broker.
      const revoke = await revokeApple(rollout, version);
      await revoke(digest(request.userSubject));
    } else if (request.userProvider === "apple") {
      if (!appleConfig.configured) {
        request.log.error("Account deletion is unavailable: Apple credentials are not configured");
        return reply.code(503).send({ error: "account deletion is unavailable" });
      }
      // Apple requires the grant to be revoked when the account goes away, and
      // the stored token is unreadable once the Keycloak user is gone — so this
      // has to happen before either deletion below.
      const brokerToken = await readBrokerToken(identityAdminConfig, request.userAccessToken, "apple");
      await revokeAppleToken(appleConfig, brokerToken);
    }

    await deleteSyncData(database, request.userSubject, {
      retireSync: Boolean(rollout),
      localAccount: local,
      deleteIdentity: local ? undefined : keycloakRunning
        ? () => deleteIdentityUser(identityAdminConfig, request.userSubject)
        : (client) => deleteRetainedIdentity(client, request.userSubject)
    });
    // Signing in again right away must create a new account, not reach this one.
    await retireNow?.();
    return { deleted: true };
  });
}

function registerHealth(app, { database, issuer, audience, jwks, releaseInfo, migrationState, rollout }) {
  app.get("/health", async () => ({ ok: true, ...releaseInfo }));

  const checkDatabase = databaseProbe(database);
  app.get("/ready", async (_request, reply) => {
    if (!(rollout?.directory && rollout.writes) && (!issuer || !audience || !jwks)) {
      return reply.code(503).send({ ok: false, reason: "identity-config" });
    }
    try {
      await checkDatabase();
      return { ok: true, ...releaseInfo, schema: migrationState.latestVersion };
    } catch (error) {
      app.log.error(error, "Readiness database check failed");
      return reply.code(503).send({ ok: false, reason: "database" });
    }
  });
}

function startMaintenance(app, database, catalog) {
  const purgeExpired = () => purgeExpiredServerTombstones(app, database);
  const cleanupTimer = setInterval(purgeExpired, 24 * 60 * 60 * 1000);
  cleanupTimer.unref();
  purgeExpired().catch((error) => app.log.error(error));

  const stopCatalog = startCatalog(database, catalog.sites, app.log);
  app.addHook("onClose", async () => {
    clearInterval(cleanupTimer);
    await stopCatalog();
    await database.end();
  });

  // Drain in-flight requests, then close the pool via the onClose hook above.
  // The timer is the backstop: if a request or a purge chunk refuses to finish,
  // exit anyway rather than sit until the container runtime sends SIGKILL.
  const SHUTDOWN_GRACE_MS = 10_000;
  let shuttingDown = false;

  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "Shutting down");
    const force = setTimeout(() => {
      app.log.error({ signal }, "Graceful shutdown timed out; exiting");
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    force.unref();
    app.close().then(
      () => process.exit(0),
      (error) => {
        app.log.error(error, "Shutdown failed");
        process.exit(1);
      }
    );
  }

  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => shutdown(signal));
}

export async function startServer({
  rollout = readConfiguration(), keys, host = "0.0.0.0", onSyncWrite, retirementWorker = startRetirements, revokeApple = appleRevoker
} = {}) {
  const { Pool } = pg;
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const releaseInfo = {
    ...(rollout && { syncRevision: rollout.revision, syncMode: rollout.operation }),
    version: packageJson.version,
    commit: process.env.NOVEL_TRACKER_COMMIT || "unknown",
    apiVersion: API_VERSION
  };
  const database = new Pool({ connectionString: process.env.DATABASE_URL });
  const issuer = process.env.KEYCLOAK_ISSUER;
  const audience = process.env.KEYCLOAK_AUDIENCE;
  // KEYCLOAK_JWKS_URL lets the signing-key fetch target a different address
  // than `issuer` (which must equal tokens' exact `iss` claim). Needed for the
  // local e2e stack: Keycloak's issuer has to be the host-reachable
  // http://localhost:8793 the browser used to sign in, but that address is
  // meaningless from inside the API container's own network namespace — it
  // has to reach Keycloak via the compose network's http://keycloak:8080
  // instead. Production only sets KEYCLOAK_ISSUER, so this defaults to the
  // prior behavior there.
  const jwksUrl = process.env.KEYCLOAK_JWKS_URL || (issuer ? `${issuer}/protocol/openid-connect/certs` : null);
  const jwks = jwksUrl ? createRemoteJWKSet(new URL(jwksUrl)) : null;
  const appleConfig = readAppleConfig();
  const identityAdminConfig = readIdentityAdminConfig();
  // Derived from the two limits above so a worst-case *legal* batch can never be
  // killed by an opaque body-size error before per-item validation runs. The
  // slack covers the JSON envelope around the array.
  const BODY_LIMIT_BYTES = MAX_MUTATIONS_PER_BATCH * MAX_MUTATION_JSON_BYTES + 64 * 1024;
  const app = Fastify({ logger: true, logController: new ApiLogController(), bodyLimit: BODY_LIMIT_BYTES });
  // pg removes disconnected idle clients itself. Without a listener the pool's
  // error event terminates Node before readiness can report the outage.
  database.on("error", (error) => {
    app.log.error({ code: error.code }, "Lost idle PostgreSQL connection");
  });
  const migrationState = await runMigrations(database);

  registerUsage(app, database);
  await registerRequestAuth(app, { database, jwks, issuer, audience, rollout, keys, onSyncWrite, version: packageJson.version });
  const retireNow = rollout && await retirementWorker(app, database, rollout, packageJson.version);

  const catalog = catalogConfig(process.env);
  const directory = rollout?.directory && allImported(rollout);
  if (directory || (issuer && jwks)) {
    const { baseUrl, realm } = identityAdminConfig;
    app.register(registerKindle, {
      identity: directory ? await kindleIdentity(rollout, packageJson.version) : null,
      renderChapter: process.env.KINDLE_READER_ENABLED === "1" ? renderChapter : null,
      database, sites: catalog.sites, issuer, jwks, identityBase: baseUrl && realm ? `${baseUrl}/realms/${realm}` : issuer
    });
  }
  registerCatalog(app, database, catalog.sites, catalog.capacity);

  registerLibraryRoutes(app, database);
  registerAccountRoutes(app, { database, keycloakRunning: Boolean(issuer), identityAdminConfig, appleConfig, rollout, version: packageJson.version, revokeApple, retireNow });
  registerHealth(app, { database, issuer, audience, jwks, releaseInfo, migrationState, rollout });
  startMaintenance(app, database, catalog);

  await app.ready();
  for (const contract of Object.values(API_CONTRACTS)) {
    for (const { method, path } of Object.values(contract.endpoints)) {
      if (!app.hasRoute({ method, url: path })) throw new Error(`Missing API handler ${method} ${path}`);
    }
  }
  await app.listen({ host, port: Number(process.env.PORT || 3000) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startServer();
