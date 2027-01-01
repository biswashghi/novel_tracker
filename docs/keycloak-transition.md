# Retiring Keycloak from Novel Tracker

**End state.** Better Auth is the only issuer for Google, Apple and the Kindle device flow. One extension client supports login, refresh, sync, chapter lookup and account actions. The API no longer reads Keycloak tables, contacts the broker or needs its keys. A reader keeps the existing opaque subject and all data attached to it. No library export, copy, reset or re-upload is required.

## Browser rollout for 1.8.3

Chrome 1.8.2 can adopt a secondary sync credential. Version 1.8.3 on Chrome, Firefox, macOS and iOS can promote a verified session and sign in directly on a fresh profile. Publishing a package does not grant access. Both services must agree on the signed-in user's immutable provider binding and the rollout revision.

Use the [signed-client checks](../deploy/better-auth/README.md#apple-release-checks) before approving the four-store release. Test Safari with a large local history. If a previous account switch ran out of storage, confirm the local owner before continuing. Never approve a real cross-account merge to test a migration.

Use the [directory runbook](../deploy/better-auth/README.md#optional-browser-directory) to expand from the reviewed pilot to verified imports. Reconcile provider links, disablement, deletions and all exceptions first. Keep new registration off in Better Auth while Keycloak can create accounts. At cutover, [stop first broker logins](../deploy/better-auth/README.md#registration-cutover) and reconcile any intervening registrations. After cutover only Better Auth creates new accounts. Existing linked users can still use Keycloak on older clients. New accounts work on 1.8.3 or later and on the [Kindle web library](kindle.md). Keep the issuer available in verify-only mode if enrollment must pause.

## Sequence and exit criteria

| Phase | Work | Evidence needed to proceed |
| --- | --- | --- |
| 1. Rehearse and protect | Back up both databases, provider configuration, issuer secret and signing material. Restore to a private environment. Inventory subject IDs, identity links, active and deleted books, history, cursors, pending mutations and receipts. | Compare counts and per-library digests privately before and after restore. Exercise duplicate writes, offline devices, account switch, Undo, and failed deletion. |
| 2. Prove both owner paths | Deploy the paired images in verify-only mode. Check revisions, existing 1.8.2 refresh and old-client fallback. Enable interactive enrollment only for the existing two pins after owner approval. | On each store build and both Apple surfaces test silent migration and direct logout, login, rotation, write, restart, second-device read and catalog. Use disposable identities for destructive cases. Confirm wrong-account selection never merges libraries. |
| 3. Make Better Auth authoritative | Inventory all Keycloak subjects including accounts with no library or unusual links. Dry-run and review identity plans. Preserve IDs, bind by provider and upstream ID, and reconcile changes made during import. Put unresolved or duplicate links on hold. Preserve the disabled, deleted and revoked states. | Every eligible subject maps exactly once. Every exception has a recovery path. No account joins by email. Compare API authorization decisions in shadow mode and explain each difference before switching. |
| 4. Replace Keycloak reads and writes | Replace `currentBinding` with an application-owned identity directory keyed by immutable subject, with active status, revocation and approved link history. Share lifecycle events with Better Auth using authenticated, idempotent delivery. Make account deletion transactional with an immediate deny marker, Apple revocation and durable cleanup. Remove the requirement to create or delete a Keycloak user for a new account. | The staging API can start, authorize reads and writes, disable accounts and delete disposable accounts with all Keycloak connectivity blocked. Replaying old grants or imports cannot revive a deleted subject. |
| 5. Move enrollment and login | After separate approval, import small reviewed cohorts. Promote validated secondary grants to primary login on supported clients. Account for Safari’s separate app and extension slots and a shared primary session. Keep the old login until the new session rotates and the server confirms the same subject, library and cursor. Make direct login the default for returning and fresh profiles only after the full directory is reconciled. Add new-account creation for genuinely new verified provider subjects, with no implicit linking. | A returning user sees their original library immediately, including on a fresh device. Recover offline edits before any account change. No second sign-in for valid migratable sessions. Expired sessions may require provider authentication. Older clients remain serviceable. |
| 6. Replace remaining dependencies | Use Better Auth for Kindle pairing and reset legacy Kindle sessions at cutover. Rework provider secret rotation, deletion, backup/restore, readiness, monitoring, staging fixtures and deployment scripts. Check Safari’s app, extension, widget and share flows. | Exercise device-code expiry, single use, denial, sign-out and a second device. Run the full test stack, restore drill and a restart with Keycloak stopped. Verify registration, catalog, account deletion and recovery independently. |
| 7. Drain and retire | Stop new Keycloak sign-ins once all channels have compatible builds. Keep validation and the exchange bridge during the drain. Use aggregate issuer and version counters for sign-in, refresh, failed exchanges, fallback, sync and Kindle. Include offline grants and users who return late. | Require evidence of no remaining dependent clients or grant renewals over the supported return window, a tested late-return login path, current store checks and explicit owner approval. Disable the service first. Remove its routes, admin credentials, broker callbacks, jobs and infrastructure only after a successful rollback window. Retire stored data separately under the backup retention policy. |

## Rollback and continuity

- Pause invitations and new direct starts first. Keep verification, refresh, logout and the deletion worker running for existing Better Auth sessions. Do not revoke everyone to roll back a release.
- Stop expansion on a subject mismatch, unexpected library or cursor change, missing history, failed restore, sustained refresh failures or a growing retirement queue. Record aggregate diagnostics only. Keep account, token, device and library data out of the API usage ledger.
- Before new Better Auth-only identities exist, retain the previous paired images and protected manifest. A direct-only session has no Keycloak refresh token. If verification must be disabled, that user may need to sign in again. Preserve local data and pending edits through that recovery.
- After new registrations move, rolling back to a Keycloak-only verifier would strand new accounts. Keep a tested dual-verifier release available until retirement. Carry forward all deletes, provider revocations and identity changes. Never restore an older production library snapshot over later edits as an auth rollback.
- Keep the existing v1 sync API and mutation receipts. No temporary sync API is necessary. Any incompatible public API change must follow the [API lifecycle rules](sync-api.md#api-lifecycle-rules) independently of issuer retirement.

## Switch Keycloak off

Do this only after the exit criteria for phase 7. The switch is off by default.

1. Confirm that the Apple releases with direct sign-in are live and that `novel-better-auth-apple.timer` renewed the Better Auth Apple secret.
2. Deploy this release once with Keycloak still on. It is the rollback target.
3. Set `KEYCLOAK_RETIRED=1` in `/etc/novel-tracker/app.env` and deploy again.

The second deployment starts the API without Keycloak, skips its setup script and health checks, and answers old token refreshes with `invalid_grant`. Installed clients then drop the old login, keep the local library and offer sign-in again. Keycloak stops only after the public checks pass. A failed deployment returns to the running Keycloak.

To switch back, set `KEYCLOAK_RETIRED=0` and deploy. Keycloak's tables stay in PostgreSQL, so remaining logins work again. Accounts deleted in the meantime stay deleted.

## Code dependencies to remove last

The verifier and ticket issuer in `server/sync-access.js` and `server/sync-offer.js` still query Keycloak. `server/index.js` uses Keycloak admin deletion while `KEYCLOAK_ISSUER` is set, and deletes the retained rows directly when it is empty. Kindle uses Better Auth in imported directory mode. Legacy stacks retain Keycloak device login. `src/lib/auth.js` and `safari-native/AppAccount.swift` retain legacy authorization and refresh. Keep those paths, the realm and old callbacks until the evidence above is available. The [pilot runbook](../deploy/better-auth/README.md) describes the current operational modes.
