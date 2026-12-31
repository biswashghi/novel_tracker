# Release runbook

## Versioning

One version number, `package.json`'s `version` (semver), is the release
identity across all four stores — Chrome and Firefox each get it as their
`manifest.json` version, and both Safari targets (macOS, iOS) get it as
`MARKETING_VERSION`. All of that is derived automatically by `build.mjs`
and `package-safari.sh`; never hand-edit a version field in a generated
manifest or Xcode project directly.

Apple additionally needs a *build number* (`CURRENT_PROJECT_VERSION`),
which `package-safari.sh` sets to `git rev-list --count HEAD` — independent
of the marketing version, and always increasing. Chrome and Firefox don't
have an equivalent concept: each only requires its single version string to
be new and strictly increasing, which a `package.json` bump already
guarantees on its own. Apple's App Store Connect instead requires
uniqueness on the *pair* (marketing version, build number) — and TestFlight
specifically expects you to upload multiple builds under one
still-unreleased marketing version while iterating on beta feedback, only
the build number changing between those uploads. That same marketing
version then carries through unchanged to the eventual App Store
submission — there's no separate beta-version scheme, just the ordinary
`package.json` version plus a build number that happens to change more
often. See [AGENTS.md](../AGENTS.md) for the fuller rationale.

## Cutting a release

A release is a version bump merged to `main`. Bump it in the pull request
that carries the change (or in its own pull request when batching):

```bash
npm version patch --no-git-tag-version   # or: minor | major
```

The same pull request adds the version's release plan in
`docs/release/notes/<version>/`; the `PR Gate` fails without it:

| File | Used for |
|---|---|
| `app-store-ios.txt` | "What's New" for iPhone and iPad |
| `app-store-mac.txt` | "What's New" for the Mac |
| `firefox.txt` | Release notes on the Firefox Add-ons version |
| `chrome.txt` (optional) | Text to paste into the Chrome listing; the release summary shows it |
| `release.json` (optional) | `{ "apple": "hold" }` to skip both Apple uploads, `{ "apple": "testflight" }` to stop at TestFlight, `{ "screenshots": true \| false }` to always or never replace store screenshots |

Keep each file under 4,000 characters (the App Store's limit), written for
readers rather than for the code. `scripts/release-plan.mjs` checks them.

Commit `package.json` and `package-lock.json` with the rest of the change and
merge through the usual `PR Gate`. Nothing else is run by hand: `.github/
workflows/release.yml` runs on every push to `main`, does nothing while the
version already has a `v<version>` tag, and otherwise:

1. builds and validates the Chrome, Firefox, and Safari packages;
2. validates the committed listing files and binds all three packages, ordered
   images, Chrome dashboard ZIP and gallery to the version and commit in
   `release-manifest.json`;
3. waits for approval of the `production` GitHub environment (Actions → the
   run → *Review deployments*) — one approval covers every store;
4. publishes:
   - **Chrome Web Store**: the package goes to review (usually minutes). The
     API can't edit the listing, so the run's summary shows `chrome.txt` to
     paste in, and a `chrome-listing` artifact holds a versioned ZIP with the
     first five ordered 1280×800 browser images, both tiles and upload instructions;
   - **Firefox AMO**: the package with `firefox.txt` as its release notes,
     and all eight browser screenshots replaced when they changed;
   - **App Store (iOS and macOS)**: each is submitted for App Review with its
     "What's New" and screenshots (when they changed), and released
     automatically once Apple approves it. The build is on TestFlight too.
     With `{ "apple": "testflight" }` both platforms stop at TestFlight
     instead, with the notes as "What to Test";
5. creates the `v<version>` tag and a GitHub Release holding the manifest and
   the three ZIPs.

For a Chrome and Firefox release with `"apple": "hold"`, the workflow still builds and validates the Safari package. It skips the entire App Store Connect publisher, including credentials, TestFlight and listing changes. Both browser publishers must succeed. The tag records the selected distribution for that version. To resume Apple publishing, use a later version with its own release plan.

The tag is created **last**. If a publish step fails, no tag exists, so the fix
is an ordinary pull request to `main` — the same version runs again on merge
(approve it again). Each store's step checks what the store already has and
skips what went through last time: the Chrome Web Store upload if its latest
upload is this version, the AMO upload if AMO has this version (screenshots
are still brought up to date), and an Apple platform whose version is already
waiting for review, in review, approved or live. So only the failed parts are
done again, and no bump is needed. AMO throttles bursts of requests; the
release waits as long as AMO asks and retries.

If tagging or attaching assets fails after store acceptance, rerun the
failed finalization job in the same workflow run. It verifies an existing
tag against the run commit, creates a missing release, and replaces incomplete
uploads from that run’s artifacts. A failed tag lookup or a tag pointing at
another commit stops the job. Leave the successful store jobs alone.

Every store submission is the same commit and the same `package.json`
version. There is no separate beta channel: a bump made only to get an iOS
build to TestFlight (`"apple": "testflight"`) still submits Chrome and
Firefox builds.

## Review and recover listing assets

Routine PRs check browser layouts and upload a `listing-review-pr*` gallery.
A warning signals UI edits without updated artwork. Review the gallery to
decide whether those changes need new screenshots. The release workflow
copies the 40 Apple captures, eight shared browser images and two tiles from
the release commit. Both workflows verify `store-assets/listing-sha256.json`.
Neither runs Simulator or regenerates the artwork.

To refresh the listing follow the [capture guide](../.claude/skills/app-store-screenshots/SKILL.md).
Use `npm run assets:all` locally or manually start **Store artwork and native screenshots**
in Actions. Review the generated files, run `npm run store:approve` and commit
the images and checksum file. Run `npm run store:bundle` to reproduce the
release gallery from the committed inputs.

Download the release run's **release-candidate** and open
`listing/gallery.html`. Check the summary for the source commit and changes.
Review every image, including the scripted iPad popover, and compare the
version and run with the intended release. Decline stale runs. The
publishers verify the manifest digest, packages, image contents, dimensions,
order and archive inventory. They use these files directly. Chrome and
Firefox share the same desktop images. The iOS upload uses five images
from each Duo display in the order in `scripts/duo-order.json`.

After all publishers succeed, the GitHub Release stores the recoverable
`listing-backup.zip` and `listing-results.json`. A missing baseline means
review the full set. Only successful deliveries advance the ordered hashes.
A TestFlight run leaves Apple listing hashes unchanged. For partial failures
use **Re-run failed jobs** on the same candidate. Check the receipt artifacts
and store versions first. A new workflow run cannot reuse another run's
temporary receipts. If an image upload failed, use the prior successful
release's backup to recover the listing and check order before retrying.

For Chrome, follow `Chrome.txt` and the summary's dashboard decision.
After saving and independently checking the live dashboard, run these
commands from the extracted candidate directory to record completion on
the matching GitHub Release. Never record completion for a skipped upload.

```sh
jq '{version, digest: .digests.chrome}' release-manifest.json > chrome-complete.json
gh release upload "v$(jq -r .version release-manifest.json)" chrome-complete.json --repo biswashghi/novel_tracker
```

**App Store header and search results** (iOS/iPadOS 27 and later) have no
App Store Connect API, so they are uploaded by hand like the Chrome listing.
The candidate's `listing/` folder and gallery hold the reviewed
`app-store-header-3840x1646.png` (21:9) and
`app-store-search-results-3840x2560.png` (3:2), generated from the brand with
the art inside Apple's safe areas. Upload them in App Store Connect, Product
Page Information, Header and Search Results. A live version can take approved
assets without a new submission. They are in no store's fingerprint, so
changing them never triggers an automated listing upload.

App Review is the one step no automation skips. A rejection is answered in
App Store Connect; until it is, that platform can't take the next version,
and its publish step fails on the next release (the other stores are
unaffected).

The API server is deployed independently; see
[operations.md](operations.md#deploy).

## Backend and store rollout compatibility

Store approvals and automatic updates lag behind the server deployment. Treat
the version currently available in each public store as a supported production
client, even after newer source has reached `main`.

Changes to shared chapter checks can require an API deployment even when
`server/` has no changes. The server reads the site registry in `src/sites/`
and rejects an entire batch if any work is unknown. For example, before
approving the 1.5.0 store release with WEBTOON support, wait for the merged
commit to pass the **Novel Tracker API** workflow, deploy it from `main`,
and check that [readiness](https://api.novel.bghimire.com/ready) reports the
expected commit. Approving **Store release** does not deploy the API.

For a change that affects both the API and an extension:

1. Deploy an additive, backward-compatible server change first. It must still
   accept requests from every currently published extension version.
2. Publish the extension update and verify the signed store build against
   production.
3. Wait for store approval and sufficient client adoption before removing old
   server behavior in a later release.

If the client has to ship first, it must support both the old and new server
behavior. Do not use a server deployment to force an immediate store-client
upgrade; users do not control store review and update timing.

Released tags are never moved or deleted.

Every API-calling build must also be visible in the API usage ledger. Before
shipping, verify the candidate sends its API version, manifest/app version, and
platform headers and that staging records the tuple in `api_client_usage`.
Changing an existing API contract in place is prohibited; follow the version
lifecycle and evidence gates in [sync-api.md](sync-api.md#api-lifecycle-rules).

## One-time CI setup

The `production` GitHub environment needs a required reviewer and a deployment
policy allowing `main`. Store credentials are repository secrets; each
publisher script exits before contacting its store if any are missing.

| Store | Secrets | One-time setup |
| --- | --- | --- |
| Chrome | `CHROME_WEB_STORE_EXTENSION_ID`, `STUDIO_CHROME_WEB_STORE_CLIENT_ID`, `STUDIO_CHROME_WEB_STORE_CLIENT_SECRET`, `STUDIO_CHROME_WEB_STORE_REFRESH_TOKEN` | [chrome.md](release/chrome.md#one-time-ci-publishing-setup) |
| Firefox | `STUDIO_AMO_API_KEY`, `STUDIO_AMO_API_SECRET` | [firefox.md](release/firefox.md#one-time-ci-publishing-setup) |
| Safari | `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_P8`, `APPSTORE_CERTIFICATES_FILE_BASE64`, `APPSTORE_CERTIFICATES_PASSWORD`, `APPSTORE_INSTALLER_CERTIFICATES_FILE_BASE64`; optional `APPSTORE_INSTALLER_CERTIFICATES_PASSWORD` when the installer export uses a different password | [safari.md](release/safari.md) |

The workflow maps each studio secret to the existing publisher environment
variable. Keep the previous credentials through the first successful routine
release. For rollback, remove the `STUDIO_` prefix from all secret references
for the affected store in a reviewed workflow change. Leave the extension ID
and Apple settings unchanged. Check the store's submission status before
retrying a failed job so an accepted upload is not repeated.

## Platform-specific steps

Manual verification and store-listing steps that can't be automated are
split into the following documents:

- [Chrome / Edge release](release/chrome.md)
- [Firefox release](release/firefox.md)
- [Safari release](release/safari.md)
