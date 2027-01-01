# Production operations

## Deploy

Every push to `main` builds an immutable API image, scans it, and runs the API
contract tests (`make api-test`) against it on a clean Postgres + Keycloak
stack. That is the regression gate: `tests/server-sync-api.test.mjs` exercises
every registered API version, and `npm run api:compatibility` (in
`verify:quick`) refuses to drop or break a version that installed clients
still use — see [sync-api.md](sync-api.md#api-lifecycle-rules).

Production deploys only on a manual run of the *Novel Tracker API* workflow
(Actions → *Run workflow* on `main`), approved through the `production`
GitHub environment. The run refuses to deploy a commit whose push build did
not succeed, resolves that push's image digest, and never rebuilds.
Before updating services, the VPS compares reader settings in the previous
and candidate API images under the deployment lock. It runs the
[Kindle checks](kindle.md#reader-compatibility) in a temporary
`novel-tracker-kindle-scan` Compose project with its own renderer and proxy.
The candidate image supplies the public samples and host allowlist.
The check has no library or database access. A first install checks all
configured readers. An existing install requires its previous image locally.
If activation fails, check the workflow summary. Retry transient failures
or keep the affected adapter at `kindleReader: { enabled: false }` until fixed.

Deployment updates only the `novel-tracker`
Compose project and `/opt/shared-caddy/apps/novel-tracker.caddy`; it never recreates
the proxy. It waits for Keycloak, configures the API audience mapper, repairs the
known Chrome, Firefox, and Safari extension callbacks, installs the
monitoring timer, and verifies local/public readiness plus the
expected Git commit reported by the running image.

The local `scripts/deploy-vps.sh` is limited to validation and upload. The
complete VPS sequence is readable in `scripts/remote/deploy-production.sh`,
with routing in `deploy/novel-tracker.caddy.template`.
`make deployment-test` exercises both successful orchestration and rollback
after failed public verification.

The Postgres volume is explicitly named `infra_postgres-data` (a holdover from
the original Compose project name). Do not rename it: it contains both
synchronized novel state and Keycloak identity data.
Both remote environments use `compose.yml` with `compose.production.yml` on
their respective hosts. Scripts read secrets directly from root-owned
`/etc/novel-tracker/app.env`; they never copy the file into the Git checkout.

## Better Auth

Every `main` build also publishes `novel-tracker-better-auth`. The API image label
`com.novel-tracker.better-auth` records its digest, so a deployment always uses
the tested pair. Deployment updates only the `auth` service of the
`novel-better-auth` Compose project, before the API. Its database keeps running.
Both services must report the same sync revision, or both previous images are
restored. Issuer migrations run at startup and must work with the previous image,
because a rollback does not undo them.

Deployment skips Better Auth on a host without `/etc/novel-better-auth/sync/rollout.json`.
Its secrets, `compose.env`, signing key and public route are set up once by hand.
`novel-better-auth-apple.timer` renews its Apple secret weekly. The monitor
watches both of its containers.

## Optimized Keycloak runtime

The main build reuses a GHCR image tagged by the hash of the Dockerfile,
builder and Apple provider installer. It records the Keycloak digest in the
API image label `com.novel-tracker.keycloak`. Regression tests pull both
digests. Production reads the label from the tested API image and sets
`NOVEL_KEYCLOAK_IMAGE` in the VPS environment. Retain both previous images,
the previous Compose files and the legacy provider JAR for rollback across
the first optimized deployment. Apple credentials stay in the API runtime.

For the upgrade from 26.1.5 to 26.8.3, check the running version with
`docker compose exec -T keycloak /opt/keycloak/bin/kc.sh --version` using the
production Compose project and environment. Check **Forgot password** in
each realm, including `master`. The repository's realm import does not tell
you the current setting on an existing database. Disable self-service resets
on affected installations until patched and review reset and login events
for [CVE-2026-18963](https://github.com/keycloak/keycloak/security/advisories/GHSA-6qm4-x97f-55fh).

Before deployment, rehearse the upgrade on a restored database and verify
the pre-upgrade backup. Keycloak can migrate its schema on startup. The
deploy script's automatic image rollback does **not** restore PostgreSQL.
If a downgrade is necessary after migration, stop writes and follow the
[Keycloak rollback guidance](https://www.keycloak.org/docs/latest/upgrading/index.html)
with the matching backup. The database also contains library data, so
account for writes since the backup before restoring it.

During deployment, `scripts/configure-keycloak.sh` assigns the built-in
`kc-admin-api` default scope to the existing service client identified by
`KEYCLOAK_ADMIN_CLIENT_ID` before Apple provisioning. This adds the scope
and audience required by the Admin REST API. Keep the scope off the public
extension client. If provisioning returns HTTP 401, verify that assignment
and obtain a fresh service token.

For a local build run `make keycloak-image`. The ephemeral staging tests
generate a throwaway ES256 key, create and refresh the Apple provider and
submit an invalid callback. A 400 response and an invalid-state log entry
are expected in staging. This does not test Apple's live authorization.

Keycloak uses G1 with a 128 MiB initial heap and a 512 MiB maximum heap.
There is no hard container cap. Check total memory, restarts, GC pressure
and sign-in latency during rollout. When PostgreSQL must be replaced, stop
the API and Keycloak first with a 30-second grace period so JDBC discovery
can deregister the old node. API-only changes leave Keycloak running.
Check the startup logs for unexpected augmentation or cluster join retries.
Verify OIDC discovery and Apple sign-in after the first deployment.

## Backups

Hetzner's full-server backups are the only scheduled backup. They cover every
database on the host, including Better Auth's. Check in the Hetzner console that
they are on and recent.

Each deployment also takes a PostgreSQL dump of the main database, checks it and
restores it into an isolated container before changing anything. These dumps are
only for undoing a release. They are in `/var/backups/novel-tracker` with SHA-256
sidecars, mode `0600`. Each new dump deletes those older than 14 days. To take
one by hand:

```bash
sudo systemctl start novel-tracker-backup.service
```

## Restore drill

The verifier restores to a temporary PostgreSQL container with external
networking disabled. Cleanup removes the container and its anonymous data
volume on success and failure. The original dump stays in the backup directory.

```bash
sudo /opt/novel-tracker/scripts/verify-backup.sh
```

## Health checks

- API liveness: `https://api.novel.bghimire.com/health`
- API readiness: `https://api.novel.bghimire.com/ready`
- OIDC discovery: `https://auth.novel.bghimire.com/realms/novel-tracker/.well-known/openid-configuration`

`/health` proves only that the process can answer. `/ready` also proves database
connectivity, required identity configuration, the migration version, and the
running app version/commit and current API version. Configure an external uptime
monitor for readiness and OIDC discovery. The deployment smoke test is not
continuous monitoring.

Docker checks PostgreSQL over TCP and probes the API and Kindle renderer
with BusyBox `wget` every 30 seconds after startup. The database and API
start with five-second probes and the renderer starts with two-second probes.
PostgreSQL needs three consecutive failures (roughly 90 seconds) to be
marked unhealthy. The API
still tests the database on each readiness check. Concurrent probes share one
query and the two-second deadline includes pool checkout. Healthy probes skip
request logging. A failed probe emits `probe-failed`.

## Host and sync monitoring

Deployment enables `novel-tracker-monitor.timer`. Every five minutes a
short-lived Python process reads Linux counters, Docker status, recent API
logs. It opens no port and makes no HTTP or database
requests. Check the timer and look for two consecutive samples after deployment.

```bash
sudo systemctl list-timers novel-tracker-monitor.timer
sudo journalctl -t novel-tracker-monitor --since '1 hour ago' -o cat
sudo journalctl -t novel-tracker-monitor --since yesterday -p warning -o cat
sudo journalctl -u novel-tracker-monitor.service -n 20
```

- The first sample establishes counters. Later samples include host non-idle
  CPU (including I/O wait), available RAM, swap used, 60-second memory pressure,
  free root disk space, default IPv4 interface traffic, drops and errors.
  Compare TCP retransmits with `OutSegs` and `TCPSynRetrans` in each namespace.
  The Kindle renderer and its egress proxy have separate samples. Shared
  Caddy includes other sites. Container `cpuUsec` is the interval delta
  and `memoryMiB` includes cgroup cache. Restarts are per container.
- `requests` groups versioned API calls into push, pull and other. Each group
  reports request and error counts plus nearest-rank p50 and p95 for available
  durations and declared byte lengths. See [upload profiling](sync-performance.md).
  Treat small counts and interrupted windows cautiously. The log scan covers
  at most ten minutes and 10,000 lines from the current API container.
- Warnings include less than 256 MiB available, disk at least 85% used,
  failed probes, 5xx responses, unavailable or unhealthy containers, OOM kills,
  and incomplete monitoring. Warnings stay in the journal. External paging
  requires a separate alert destination.
- Only the latest counters persist in the root-only directory
  `/var/lib/novel-tracker-monitor`. Aggregate history follows journal retention.
  No payloads, account IDs, headers or raw URLs are copied into this history.
  The timer can be stopped independently with
  `sudo systemctl disable --now novel-tracker-monitor.timer`. A future deployment
  re-enables it.

Leave swap configuration to the host operator. If sustained memory pressure or
OOM kills appear, inspect container growth before considering a small swap
reserve on the shared host.

## API client adoption

Each authenticated API request updates a privacy-safe aggregate row containing
only API version, extension/app version, platform, first/last seen, and request
count. Inspect adoption before any API lifecycle change:

```sql
SELECT api_version, client_platform, client_version,
       first_seen_at, last_seen_at, request_count
FROM api_client_usage
ORDER BY api_version, client_platform, last_seen_at DESC;
```

Absence from a store dashboard or rotating logs is not evidence. Keep an old API
fully supported until every known installation has upgraded or been removed,
then require seven quiet ledger days and current checks for all four distribution
channels. Capture the installation confirmations, query window, and distribution
evidence in `docs/api-retirements/<version>.md`; one owner-approved PR retires
the handler with no separate deprecated phase. See
[the API lifecycle rules](sync-api.md#api-lifecycle-rules).

## Scaling limits

These hold for the current single-container deployment and are the first things
to revisit before scaling out.

**Rate limiting is per process.** `requestWindows` in `server/index.js` is an
in-memory `Map` keyed by subject (120 requests/minute). Running more than one
API container multiplies the effective limit by the container count; horizontal
scaling needs a shared store or a gateway-level limiter instead.

**Schema.** Ordered SQL files in `server/migrations/` are checksummed in the
`schema_migrations` table and run under an advisory lock. Never edit an applied
migration; add the next numbered file and use expand/migrate/contract changes.
`sync_mutations` carries `idx_sync_mutations_subject_sequence`,
which serves the pull query (`WHERE subject = $1 AND sequence > $2 ORDER BY
sequence`). It is created by the bootstrap DDL, so a redeploy is enough to add
it to an existing database. There is deliberately no index on
`mutation->>'novelId'`: the only query that filters on it is the daily tombstone
purge, which is not worth taxing the hot insert path for.

**Request limits.** At most 500 mutations per batch and 8 KB of JSON per
mutation; the Fastify `bodyLimit` is derived from those two so a worst-case
legal batch is never refused before per-item validation. Raising either
constant raises the body limit automatically.

**Tombstone purge and log truncation.** The daily job walks subjects in
keyset-paginated chunks of 100, taking the same per-subject advisory lock the
mutation path uses. It no longer holds one transaction across every user. In
the same pass it deletes `sync_mutations` rows and receipts older than 30 days
and raises `sync_states.log_floor_sequence` in that transaction; pulls with an
older cursor are served from the state blob (see
[sync-api.md](sync-api.md#get-v1synccursoropaque-cursor)).

**Shutdown.** SIGTERM/SIGINT drain in-flight requests via `app.close()` and then
close the pool, with a 10-second backstop that force-exits rather than waiting
for the container runtime's SIGKILL.

## Retention and deletion

Delete tombstones are synchronized for 30 days. The API cleanup job then purges
the novel, its mutation history, and canonical ID mappings.

`DELETE /v1/account/data` removes all synchronized records for the authenticated
subject while leaving the browser's local library intact.

`DELETE /v1/account` deletes the account itself, as App Store guideline 5.1.1(v)
requires: it revokes the Apple token for Apple-created accounts, erases the
synced data, and then removes the Keycloak user — in that order, so any failure
short of the last step leaves the reader able to retry. It returns `503` without
touching anything when the credentials below are missing, rather than performing
a partial deletion that leaves the account alive. The local library is never
touched. A hash of the deleted account's ID stays in `account_deletions`
permanently, so an older login on another device cannot upload the library again.
With [Keycloak retired](keycloak-transition.md#switch-keycloak-off), the same
transaction deletes the user's rows from the retained Keycloak tables instead.

## Identity providers

Version 1.8.3 supports direct Google and Apple sign-in through Better Auth.
After [registration cutover](../deploy/better-auth/README.md#registration-cutover),
only Better Auth creates accounts. Linked Google and Apple identities keep
their original subjects and libraries. Never link accounts by email. The
legacy realm allows duplicate addresses to preserve existing accounts.
Better Auth refuses new registrations that collide with reserved addresses.

Keep the Keycloak providers enabled for returning readers on old versions.
The realm and both providers use a first-login flow that directs unlinked
readers to update. Check these bindings after a restore, provider change
or credential rotation before resuming sign-in.

Deployment also makes `firstName` and `lastName` optional in the realm user
profile. Apple supplies names only on the first authorization, so retries and
returning users may have a verified email without names. Names are retained
when supplied; missing names must not interrupt sign-in with Keycloak's Review
Profile form. The configuration preserves other profile attributes and their
validation and permissions, including the required email address.

Keycloak's generic OIDC broker only accepts a GET callback, but Apple sends a
cross-site POST when `name` or `email` is requested. Production therefore
uses the version-pinned, checksum-verified
[`klausbetz/apple-identity-provider-keycloak` 1.18.0](https://github.com/klausbetz/apple-identity-provider-keycloak/releases/tag/1.18.0)
JAR. The image build adds it to Keycloak 26.8.3 before running `kc.sh build`.
Keep provider mounts out of Compose. `rotate-apple-secret.mjs` refuses to configure
Apple until Keycloak exposes the `apple` provider factory. The JAR uses internal
Keycloak SPIs, so any Keycloak upgrade must be paired with a compatible Apple
provider release and an end-to-end Apple and Google sign-in test.

`/etc/novel-tracker/app.env` must carry:

| Variable                                                                  | Purpose                                                                                                                                                                     |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KEYCLOAK_ADMIN_CLIENT_ID`, `KEYCLOAK_ADMIN_CLIENT_SECRET`                | Service-account client with `realm-management` roles `manage-users` and `manage-identity-providers`, used to delete Keycloak users and create or refresh the Apple provider |
| `KEYCLOAK_ADMIN_URL`                                                      | Optional; container-internal Keycloak address, for the same reason `KEYCLOAK_JWKS_URL` exists                                                                               |
| `APPLE_TEAM_ID`, `APPLE_SERVICES_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Sign in with Apple credentials, used to revoke Apple tokens and to mint the provider's client secret                                                                        |

`APPLE_SERVICES_ID` is the Services ID from the Apple Developer portal, not the
app's bundle identifier, and its return URL must be
`https://auth.novel.bghimire.com/realms/novel-tracker/broker/apple/endpoint`.

**Apple's client secret expires within six months.** It is an ES256 JWT rather
than a fixed string, and when it lapses every Apple sign-in fails in a way that
looks like a Keycloak broker fault rather than an expiry.
Production deployment runs `scripts/rotate-apple-secret.mjs` once immediately:
the first run creates the `apple` identity provider, while later deployments
refresh its client secret. Keycloak 26.1.5 could not change an existing identity
provider's type via PUT, so the first deployment with the JAR deletes and
recreates the generic-OIDC `apple` instance under the same alias. This is a
complete migration: the old generic configuration and provider mappers are
discarded, and the new instance is populated from `APPLE_*`. There are no
active Apple accounts linked to the old instance. It does not restore the
generic provider if creation fails; fix the error and rerun the one-shot
service to create the Apple provider.
`novel-tracker-apple-secret.timer` runs the same
one-shot container monthly so the secret cannot reach Apple's expiry ceiling.
Run `npm run keycloak:apple` from a complete repository checkout after changing
any `APPLE_*` value when an out-of-band refresh is needed.

After deploying to staging, confirm the Apple provider factory is available and
the `apple` instance has `providerId=apple`. A POST to
`/realms/novel-tracker/broker/apple/endpoint` with an invalid `state` should
no longer return 405. That callback check only verifies the adapter is loaded;
with an Apple Services ID whose return URL points at staging, test first and
repeat sign-in, private-relay addresses, Google sign-in, and deletion of an
Apple-created account (including grant revocation) before promoting to prod.
