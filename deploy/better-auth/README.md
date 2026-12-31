# Upgrading signed-in sync clients

This directory extends the existing parallel Better Auth service. Its Compose files layer onto the pilot service and sync API. They do not provision either service or change the interactive login provider.

## Supported upgrades

| Client | First build with sync handoff |
| --- | --- |
| Chrome | 1.8.2 |
| Firefox | 1.8.3 |
| Safari on macOS and iOS, including the app library | 1.8.3 |

The exact supported release pairs are in `server/sync-rollout.mjs`. Review that matrix when shipping a new build. PR builds, unknown platforms, Kindle and earlier releases stay on Keycloak. Request headers identify compatibility only. They do not confer access.

The same Keycloak subject continues to own each library. The sync API verifies the old session and its active provider link, then issues a short-lived signed ticket for the current cursor and client challenge. The issuer checks the ticket, provider, upstream ID and subject, consumes its unique ID once, then creates a separate Better Auth session. The client tests a refresh and checks for an unchanged library ID and cursor before saving. An empty account can enroll at cursor zero without creating a cloud library. Migration itself sends no mutations.

The app and Safari extension keep separate secondary credentials in the device Keychain. Each is tied to the shared login. Signing out clears both slots. Chrome and Firefox use extension-local storage. The original login remains available for fallback, catalog access, account deletion and interactive sign-in. Expired or missing Keycloak sessions cannot be silently migrated. The reader must sign in normally first.

## Production controls

* No configuration enables enrollment by default. The API needs `NT_MIGRATION=approved-v1`, `NT_OWNER_SYNC=read-write` and `NT_SYNC_INVITES=enabled`. For compatibility the existing OAuth client ID and handoff protocol retain their original names.
* The pilot files in the protected runtime directory use `owner-v1`. This always selects just the two existing subject and provider fingerprints. Both services independently verify membership. The API rechecks the active identity link and account deletion marker for each Better Auth sync request.
* The service loads `handoff.mjs` at `/srv/pilot/handoff.mjs` and registers its plugin only in the private issuer. Its internal endpoint must never be exposed by the public router. Keep the existing issuer service and signing mounts. Only the API gets the ticket signing key. Both overlays mount the same rollout module.
* The manual overlays expect the files listed in `api.yaml` and `auth.yaml` in the browser directory beside the prior pilot. Confirm that the API entrypoint matches the deployed API revision plus the reviewed auth changes. Preserve these mounts during a later full API deployment. The currently deployed base API reports its own image version independently of the overlay.
* To pause new invitations remove `NT_SYNC_INVITES` and recreate only the API. To revert verification as well, restore the previous API and issuer overlays or disable the feature. Clients retry an authentication rejection with Keycloak. No library restore, session deletion or database reset is part of rollback.

## Preparing a future cohort

Run the export inside the API service with the existing database connection. Use `node /app/deploy/better-auth/export.mjs --counts` for an aggregate preflight. The query requires an enabled, verified account with one unique Google or Apple link and no active deletion marker. It excludes ambiguous verified emails, service accounts and unlinked records. Review exceptions separately. Never join or merge libraries by email.

The following operations are separate from deploying the pilot.

1. Review the eligible set. The exporter's `--bindings` output contains subject and provider tuple hashes only. Keep this manifest private. A later import must match the approved set exactly. Recheck if the source changes.
2. Pass `--pipe` output directly into `node /srv/pilot/import-identities.mjs --dry-run` inside the issuer over a private pipe with pipeline failure propagation. The pipe contains private identity data. Do not log, display or persist it. The dry run rolls the transaction back. The importer rejects conflicting emails, subjects or provider links and leaves matching rows untouched.
3. For an approved import only, mount the reviewed manifest at `/run/nt-pilot/import-approved.json` in a one-off issuer container and use `--apply`. The serving deployment deliberately lacks that mount. Imported records do not become eligible merely because they exist in Better Auth.
4. To enable a reviewed group, prepare matching runtime configurations with mode `approved-v1` and the selected `bindings` array. Retain the API signing key and the issuer verification key, never copying the signer to the issuer. Activate the issuer before enabling API invitations. Never use an open-ended wildcard. Check aggregate failures, completed syncs and unchanged libraries before expanding.

## Disposable verification

Install the root dependencies and run `npm ci --prefix deploy/better-auth`. Install the project's Playwright Chromium, Firefox and WebKit engines. The lab uses local Keycloak and PostgreSQL images listed in `lab/lab.yaml`, an isolated Docker Compose project and a full checkout containing the 1.8.1 baseline. Run `bash deploy/better-auth/lab/lab.sh` from the checkout. If Docker cannot mount the checkout, set `LAB_SCRATCH` to a shared, writable directory.

The lab loads the unpacked Chromium extension into disposable profiles. The Firefox and WebKit runs use the real engines with test adapters for extension and native messaging APIs. They do not replace testing signed packages on Apple devices or a store-installed Firefox copy. Test accounts, provider links and library edits are synthetic. No production credentials are required.
