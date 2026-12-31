# Upgrading signed-in sync clients

This is the optional Better Auth issuer for the transition. Keycloak remains the fallback. See the [complete transition plan](../../docs/keycloak-transition.md). Shipping an extension or creating an issuer image cannot enroll a reader.

## Supported upgrades

| Client | First build with sync handoff |
| --- | --- |
| Chrome | 1.8.2 |
| Firefox | 1.8.3 |
| Safari on macOS and iOS, including the app library | 1.8.3 |

The exact supported release pairs are in `server/sync-rollout.mjs`. Review that matrix when shipping a new build. PR builds, unknown platforms, Kindle and earlier releases stay on Keycloak. Request headers identify compatibility only. They do not confer access.

The same Keycloak subject continues to own each library. The sync API verifies the old session and its active provider link, then issues a short-lived signed ticket for the current cursor and client challenge. The issuer checks the ticket, provider, upstream ID and subject, consumes its unique ID once, then creates a separate Better Auth session. The client tests a refresh and checks for an unchanged library ID and cursor before saving. An empty account can enroll at cursor zero without creating a cloud library. Migration itself sends no mutations.

The app and Safari extension keep separate secondary credentials in the device Keychain. Each is tied to the shared login. Signing out clears both slots. Chrome and Firefox use extension-local storage. In the original pilot the primary login remains available for fallback, catalog access, account deletion and interactive sign-in. Expired or missing Keycloak sessions cannot be silently migrated. The reader must sign in normally first.

## Direct Google and Apple sign-in

The same public OAuth client `novel-tracker-owner` serves both flows. In the original `owner-v1` configuration `interactive: true` is limited to the two pinned owners. A returning installation sends a hash of the last local subject as a routing hint to the issuer. In that pilot a new installation without a hint, an unapproved device, an unavailable discovery endpoint or an unrecognized provider subject takes the existing Keycloak route. A cancelled login or mismatched callback stops. A successful direct response becomes the primary credential immediately. No sync pass or Keycloak login is needed to activate it.

The issuer uses Better Auth's configured Google and Apple adapters, the existing client registrations and mounted provider credentials. Verify the registered callbacks `https://api.novel.bghimire.com/better-auth/callback/google` and `https://api.novel.bghimire.com/better-auth/callback/apple` before enabling. Preserve Keycloak's callbacks throughout the transition. The provider response is bound to the browser cookie, state and nonce. Only a signed upstream subject matching the approved pin and the imported account can produce a short-lived, one-use receipt bound to the extension's PKCE challenge. Email is display data. The original subject stays the library owner.

Both primary and handed-off credentials use the same client and route permissions in the interactive pilot. The API still verifies the current identity for every request. Earlier sync-only deployments stay restricted to sync. A directly signed-in reader can use the catalog, sync and account operations. A primary Keycloak login continues to handle account actions during silent migration. An Apple direct login retains an encrypted provider revocation token. Deletion fails closed if revocation is unavailable. Only a signed, purpose-specific request from the API can invoke the issuer's Apple revocation path.

## Optional browser directory

The deployed owner configuration does not enable this mode. Use a reviewed `approved-v1` cohort, `directory: true`, `interactive: true` and explicit `enrollmentPlatforms` containing only `chrome` and/or `firefox`. Keep the two existing owners in the cohort. The same release matrix applies. Reject an incompatible rollout before startup. Leave registration absent during an incremental rollout.

- Direct sign-in works on fresh profiles without a hint. The issuer still requires a verified upstream subject and a matching approved identity. An unknown subject falls back to the existing provider flow while registration is off.
- A successful eligible sync can advertise primary adoption. The extension rotates the grant, proves the same subject, library and cursor, checks that local edits are settled and transfers the credential between storage slots in one write. It checks the result before ending the old login. A declined offer retains the original login. A promoted grant becomes the credential for every extension action. A rollback must keep validating existing grants.
- The API sends a signed, short-lived, revision-bound session check to the issuer for each Better Auth request. The issuer checks the active session, verified account, single pinned provider link and disabled or retired status. The API independently checks local deletion markers and queued retirements. An issuer outage denies the request before its handler runs. Measure this extra round trip before broad rollout.
- Legacy handoffs still check the Keycloak session. Imported account deletion still removes the legacy identity while it exists. A migrated Apple user without an encrypted revocation token must sign back in with Apple before deletion. A data reset never retires an identity. A Better Auth-only deletion queues retirement without a Keycloak admin call.

### Registration cutover

Coexisting independent providers must never both create accounts for the same verified identity. Keep registration **off** while Keycloak can create users, including through old Apple clients. Before enabling, stop legacy creation, reconcile all active identities and exceptions, and run `export.mjs --reserved` privately. Its hashed inventory includes provider links and addresses for disabled, conflicting and unlinked users. Include the reviewed array as `registration.reserved` and set `registration.legacyCreationStopped` to true only after verifying that operational prerequisite. Treat the inventory as sensitive. This flag records an operator assertion, it cannot stop another system from creating identities.

New identities need a verified provider email, a previously unseen upstream ID and no address collision. They receive a new opaque subject. Never merge by email. Keep directory mode on after registration, even when pausing new enrollment. Reconcile all administrative disables and relinks into the authoritative directory before switch-over. The `ba.disabled_subjects` deny list takes SHA-256 subject hashes. Legacy administrative changes are not automatically replicated.

## Adoption, fallback and logout

Each pass has one authorization state. Only a readable empty credential slot and a successful legacy sync can start enrollment. Pending edits or actionable rejections defer the exchange. Deleted-book recovery copies stay available for Undo. The client rotates the candidate, checks the remote cursor and library, rereads local state, stages the credential, verifies the stored copy, then promotes that revision. An abandoned provisional credential cannot authorize sync. The last read with a commit header is one best-effort notification. Its log records receipt only. A failed notification never undoes a valid adoption.

An unavailable store, a verifier outage or an ambiguous refresh response keeps the primary login. Only an explicit invalid grant clears an expired secondary record. A rejected request can fall back once. A 503 permits replay only with the dedicated pre-handler retry header. An uncertain write stays in the normal mutation receipt and retry flow. Migration never edits the library or the API usage ledger.

Device sign-out clears local access before bounded best-effort remote revocation. A signed access token can live until its five-minute expiry. Full account deletion also blocks access at the upstream binding check and queues a signed retirement in the same transaction as the library deletion. A data-only reset never queues retirement. A failed identity request rolls the transaction back. The worker leases batches and retries failed or unacknowledged deliveries after two minutes, including in disabled mode. Keep the issuer running until the queue drains. Monitor the count of rows in `sync_retirements`. The issuer deletes the matching sessions, refresh grants, links and identity. A retired subject hash prevents a stale plan from restoring that subject. Re-registration requires a new subject and cannot inherit the old library through an email match.

## Production controls

Set `"enrollmentPlatforms": ["chrome"]` for a Chrome-only pilot. Both the API and issuer apply this limit to new sessions. Refresh and logout continue to work on all platforms. With the field omitted, the reviewed version matrix applies.

The default API has no migration configuration. There is no wildcard enrollment. The identity allowlist, exact client release matrix, and operational mode are separate. The wire value `owner-v1` remains compatible with 1.8.2. The legacy cohort format of the same name pins the two existing identities. Keep that cohort unchanged for the pilot.

1. Build from the repository root with `docker build -f deploy/better-auth/Dockerfile -t nt-pr143-issuer:local .`. Use immutable registry digests for production. The API image includes the verifier, worker, migrations and export tool. Neither service needs source mounts.
2. Prepare the protected `/etc/novel-better-auth/sync/rollout.json` with `operation`, `cohort`, `verify` and optional `interactive` (default false). The cohort is the existing `owner-v1` object with only its mode, subjects and pins, or an explicitly reviewed `approved-v1` object with bindings. The verification key is PEM public SPKI. Keep the matching private PKCS8 key in `sync/signer.pem` on the API only. Never include it in the manifest. Both services compute a revision over the mode, cohort, public key and release matrix.
3. Use `auth.yaml` with the existing `novel-better-auth` Compose project, volume, secrets, `BA_SECRET_DIR=/etc/novel-better-auth`, `BA_EDGE_NETWORK=vps-edge` and digest-pinned `BA_ISSUER_IMAGE`. Preserve the existing database and auth secret for session and signing-key continuity. Back up both databases first. The image exposes metadata, health, checked extension handlers and the gated browser callbacks. Mount the existing provider directory read-only and keep the Apple credential renewal timer active. It excludes the temporary interactive owner rehearsal and private pairing routes. Keep the existing public route to `novel-better-auth:8081`. No provider-console changes are needed for sync handoff.
4. The ordinary deployment refuses to discard manual source mounts. The first image transition needs a supervised replacement of the old overlays. Save the previous image digests and Compose files, start the issuer in `verify-only`, then use the matching API image with `compose.yml`, `compose.production.yml` and `deploy/better-auth/api.yaml`. Install that last overlay as `compose.sync.yml` in the API project. Existing installations without the protected manifest remain off. Subsequent ordinary deployments stage and restore the overlay and require matching mode and revision on API `/ready` and issuer `/better-auth/health`. A missing active manifest or mismatched signing key stops deployment.
5. `verify-only` continues authorized reads, writes and refresh but stops new exchanges. `enroll` also permits invitations for the approved release and cohort. `disabled` leaves sync on Keycloak while preserving retirement and logout. Recreate both services on mode changes, issuer first when enabling and API first when pausing. Verify both revisions and a signed-in canary after each change. Roll back with the previous paired images and manifest. Never reset a volume, restore library rows, or remove Keycloak for this change.

## Preparing a future cohort

Run the export inside the API service with the existing database connection. Use `node /app/deploy/better-auth/export.mjs --counts` for an aggregate preflight. The query requires an enabled, verified account with one unique Google or Apple link and no active deletion marker. It excludes ambiguous verified emails, service accounts and unlinked records. Review exceptions separately. Never join or merge libraries by email.

The following operations are separate from deploying the pilot.

1. Review the eligible set. The exporter's `--bindings` output contains subject, provider tuple and profile hashes. Keep this manifest private. A later import must match exactly. Email or creation time drift requires a fresh review.
2. Pass `--pipe` output directly into `node /app/deploy/better-auth/import.mjs --dry-run` inside the issuer over a private pipe with pipeline failure propagation. The pipe contains private identity data. Do not log, display or persist it. The dry run uses a read-only snapshot with no inserts or explicit table locks. The importer rejects conflicting emails, subjects or provider links and leaves matching rows untouched.
3. For an approved import only, mount the reviewed manifest at `/run/nt-pilot/import-approved.json` in a one-off issuer container and use `--apply`. The serving deployment deliberately lacks that mount. Imported records do not become eligible merely because they exist in Better Auth.
4. To enable a reviewed group, prepare a shared cohort with mode `approved-v1` and the selected `bindings` array. Retain the API signing key and the issuer verification key, never copying the signer to the issuer. Activate the issuer before enabling API invitations. Never use an open-ended wildcard. Check aggregate failures, completed syncs and unchanged libraries before expanding.

## Disposable verification

Install the root dependencies and run `npm ci --prefix deploy/better-auth`. Install the project's Playwright Chromium, Firefox and WebKit engines. The lab uses local Keycloak and PostgreSQL images listed in `lab/lab.yaml`, an isolated Docker Compose project and a full checkout containing the 1.8.1 and 1.8.2 baselines. Run `bash deploy/better-auth/lab/lab.sh` from the checkout. If Docker cannot mount the checkout, set `LAB_SCRATCH` to a shared, writable directory.

The lab loads the unpacked Chromium extension into disposable profiles. The Firefox and WebKit runs use the built extension modules in real engines with test adapters for extension and native messaging APIs. They do not replace testing signed packages on Apple devices or a store-installed Firefox copy. Test accounts, provider links and library edits are synthetic. No production credentials are required.

Run `bash tests/sync-keychain.sh` on macOS for a fresh, random Keychain namespace and synthetic credentials. After building the issuer image above, `bash deploy/better-auth/lab/deployment.sh` exercises clean startup, pause, enable and rollback on an isolated Docker network. Both scripts remove their disposable test data. The extension lab uses generated fixtures, loopback transport, locally signed provider responses and structured write events. No external provider is contacted. It checks a 1.8.2 Google session and a legacy Apple session, provider pins with quotes and Unicode, a third account outside the cohort, retirement retries, re-registration and import rollback.
