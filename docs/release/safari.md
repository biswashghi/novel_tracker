# Safari release

The Safari app and extension require macOS 12.0 (Monterey) or later on Mac.
The `macos_minimum` setting in `scripts/package-safari.sh` applies to both
Debug and Release builds. The iOS and iPadOS deployment targets are separate.
The widget needs iOS 17 or macOS 14 (`scripts/apple-app-targets.rb`); the Mac app
still runs on older versions without it.
Run `make safari-test` to compile both Apple platforms without signing.

Common preparation (run locally before packaging):

```bash
npm ci
npm test
npm run build
npm run build:safari
npm run package:safari
```

Steps:

1. Run `npm run package:safari` to produce the Xcode packaging ZIP in `release/`
   (this also refreshes `build/safari-xcode/Novel Tracker/`, the persistent
   project directory Xcode/Fastlane use directly).
2. Open `build/safari-xcode/Novel Tracker/Novel Tracker.xcodeproj`.
3. Select the Apple Developer team and verify signing settings.
4. Test on macOS and a physical iPhone/iPad before archiving and submitting.

Before submitting either platform, verify the **Support URL** for each
localization is `https://novel.bghimire.com/support/`. Check the App Review
contact and TestFlight feedback email use `bghimire.studio+noveltracker@gmail.com`.
Confirm the public App Support link opens the guide after release.

### Automated archive + upload (CI)

**Xcode version.** From April 2027 the App Store accepts only uploads built with
the iOS/iPadOS 27 SDK or later. The Safari jobs in `pr.yml` and `release.yml`
run on the `xcode-27` runner with `DEVELOPER_DIR` pointing at Xcode 27.2. When
Apple raises the minimum, move both to the newer Xcode. The iOS app already uses the scene-based life cycle
(`SceneDelegate`) and targets iOS 15, which the 27 SDK requires.

`.github/workflows/release.yml`'s `publish-safari` job (the `xcode-27` runner,
after the protected `publish-readiness` gate) runs `scripts/publish-safari.mjs`, which
shells out to Fastlane (`safari-app/fastlane/Fastfile`) using the
`APP_STORE_CONNECT_*` secrets — one lane per platform. The job imports the
Apple Distribution identity from `APPSTORE_CERTIFICATES_FILE_BASE64` and
`APPSTORE_CERTIFICATES_PASSWORD`, plus the separate Mac Installer Distribution
identity from `APPSTORE_INSTALLER_CERTIFICATES_FILE_BASE64` and
`APPSTORE_INSTALLER_CERTIFICATES_PASSWORD`. The installer password secret is
optional when both `.p12` exports use `APPSTORE_CERTIFICATES_PASSWORD`; a
dedicated value overrides that fallback. The installer identity signs the
`.pkg` Xcode exports for the Mac App Store and is not interchangeable with the
Apple Distribution identity that signs the app itself. Some Keychain exports
contain only the installer private key, without a certificate bag. For CI,
the macOS lane downloads existing `MAC_INSTALLER_DISTRIBUTION` certificates
from Apple's API and selects only a current certificate for this team whose
public key matches the P12's private key. It pairs them in a password-protected,
temporary P12 and imports the complete identity; the original private key is
never logged or uploaded anywhere else. This does not create or revoke
certificates. It fails with an explicit message if no matching certificate
exists; a misleading P12 filename cannot substitute for a matching identity.
Fastlane then creates
or repairs dedicated CI-managed iOS and macOS App Store profiles for the
containing app, extension, widget and (iOS only) share menu item, bound to the
Apple Distribution certificate. The last two have their own bundle ids,
`app.noveltracker.extension.Widget` and `app.noveltracker.extension.Share`; the
first release that includes them registers those ids, so the App Store Connect
API key needs permission to create identifiers (or add the ids by hand first).
They need no App Group or other capability. Fastlane
configures only the Release targets for explicit signing; Debug/local
development remains automatic. This avoids Apple's Xcode-managed profiles,
which cannot be selected by a manually signed CI archive:

The workflow passes the disposable keychain path to Fastlane explicitly.
Without that, Fastlane searches the runner's empty login keychain, fails to
recognize the imported certificate, and incorrectly tries to create another
distribution certificate.

Safari packaging requires a full Git checkout (`fetch-depth: 0` in both CI
workflows), because the Apple build number is `git rev-list --count HEAD`.
The packaging script rejects shallow clones before generating any artifacts,
preventing an accidental build-number reset to `1`.

Both lanes (`fastlane mac release`, `fastlane ios release`) archive, export,
and send the build to App Store Connect, then by default:

- submit it for App Review with the version's "What's New" from
  `docs/release/notes/<version>/app-store-{mac,ios}.txt`;
- replace the listing's screenshots from `store-assets/app-store/` when they
  changed since the previous release (iPhone and iPad for iOS, Mac for
  macOS), under the listing's primary language;
- release it automatically as soon as Apple approves it.

A version whose `release.json` says `{ "apple": "testflight" }` stops at
TestFlight on both platforms (internal testers), with the notes as "What to
Test" when present, and leaves the listing alone.
`scripts/publish-safari.mjs` reads the plan (`scripts/release-plan.mjs`) and
passes it to the lanes; see [../release.md](../release.md#cutting-a-release).

A platform whose current App Store version is sitting on unresolved review
feedback can't take a new version until that's answered in App Store
Connect; the API can't do that part.

Both run by default; set `NOVEL_TRACKER_SAFARI_PLATFORMS=mac` or `=ios` for
`publish-safari.mjs` to publish just one — useful when the other platform's
App Store Connect listing is in a blocking state.

To run a lane locally: `cd safari-app && bundle exec fastlane mac release` (or
`bundle exec fastlane ios release`) with `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`,
and `APP_STORE_CONNECT_P8` exported in your shell — needs `fastlane`
installed through `bundle install` using the repository's locked
`Gemfile.lock`. The same signing setup from steps 2–3 above has to already
be in place in the persistent Xcode project for this to work
non-interactively — `npm run package:safari` handles that automatically (see
the scheme-sharing and app-version notes below).

Notes:

- Packaging does not overwrite an existing Xcode project or its signing settings.
- `xcrun safari-web-extension-converter` doesn't persist any `.xcscheme`
  files — only an implicit, non-shared scheme Xcode synthesizes on the fly,
  which `xcodebuild -list`/interactive Xcode can see but Fastlane's
  `build_app` can't ("Couldn't find specified scheme ... make sure the
  scheme is shared"). `npm run package:safari` generates real, shared scheme
  files for the macOS and iOS app targets to fix this.
- `xcrun safari-web-extension-converter` also hardcodes `MARKETING_VERSION`
  to `1.0` on every regeneration. `npm run package:safari` overwrites it with
  `package.json`'s version — otherwise every App Store Connect upload
  collides with whatever version was previously uploaded.
- Every App Store Connect build needs an export-compliance (encryption
  usage) declaration before testers/reviewers can access it — confirmed the
  hard way: an uploaded build sat on "Missing Compliance" until answered
  manually in the web UI, which doesn't work for an automated pipeline. The
  app only uses standard HTTPS (`fetch`), no proprietary cryptography, so
  it qualifies for the standard export exemption. `npm run package:safari`
  sets `ITSAppUsesNonExemptEncryption = false` in both the iOS and macOS
  app Info.plist files to declare that upfront and skip the manual prompt
  on every future upload.
- The Safari build removes the unsupported WebExtension identity permission,
  bundles its background worker as a classic script, and configures a shared
  Keychain group for the app, extension, widget and share menu item.
- On iOS/iPadOS, launch the Novel Tracker app and complete Google sign-in in
  Apple's authentication sheet; the Safari extension then imports that session.
- In Xcode, select the same development team for the containing app, extension,
  widget and (iOS only) share targets so the generated Keychain access-group entitlement is
  signed consistently.
- Verify sign-in, extension enablement, token refresh, and sign-out on a
  physical iPhone or iPad before archiving.
