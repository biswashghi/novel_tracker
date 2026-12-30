# Novel Tracker Extension

Novel Tracker saves the web novel or light novel chapter you stopped on and
moves your bookmark forward as you read. It is a local-first browser extension
for Chrome, Edge, Firefox and Safari, with an app for iPhone, iPad and Mac.

The extension keeps a reading library in the browser, reopens the exact chapter
where you stopped, and keeps chapter history so accidental backtracking can be
corrected. Signing in is optional. It syncs the library between browsers and
opens it in the app.

![The library page on a computer: reading streak, activity by day, search, and novels tagged Auto](docs/pr-media/library-desktop.png)

| Save from the browser | Settings |
| --- | --- |
| <img src="docs/pr-media/short-popup-after.png" width="480" alt="The popup after saving: Saved, Auto-tracked on a supported site and Saved, Manual on another"> | <img src="docs/pr-media/short-settings-after.png" width="200" alt="The Settings page on a phone"> |

| Save from the iPhone share menu | Continue reading widget |
| --- | --- |
| <img src="docs/pr-media/short-share-extension-on.png" width="400" alt="The share form with the title and chapter filled in, then its saved confirmation"> | <img src="docs/pr-media/widget-large.png" width="300" alt="The large widget listing four novels with their chapters"> |

## Features

### In every browser

- Save the current chapter URL from the active browser tab, from the popup,
  with Alt+Shift+S, or from the page's right-click menu.
- Capture novel title, source site, chapter label, cover image URL, and reading status.
- Automatically update tracked novels when matching chapter URLs change.
- See which novels move by themselves: **Auto** marks a supported site, and
  **Manual** one where you save each new chapter yourself.
- Browse, search, sort, edit, delete, and reopen novels from the library page.
- In Cards and all phone layouts, use the arrow to resume reading and the caret to open book details.
  New chapter counts appear on the cover in compact rows.
- Choose a free accent color, layout and typeface in **Settings → Appearance**.
  Preferences stay in the current browser profile. No account is required.
- Look up missing covers on supported public book pages as you scroll. Turn
  this off in **Settings → Find missing covers**.
- Keep a per-novel chapter history trail.
- Check supported sites for new chapters, with an optional notification.
- Export and import JSON backups, or export a CSV spreadsheet, in **Settings**.
- Work without an account and keep reading data local to the browser profile.
- Optionally sign in with Google or Apple to synchronize through the Novel Tracker API.
- Resolve offline changes with deterministic HLC/remove-wins merge rules.

### On iPhone, iPad and Mac

The app comes with the Safari extension and adds:

- Two short setup steps on iPhone and iPad: turn on the extension, then save a
  first chapter.
- A **Library** tab with the same library page, once you sign in.
- A **Continue reading** widget for the Home Screen, Lock Screen and Mac desktop.
  Each novel in the medium and large sizes opens its own chapter.
- **Share → Novel Tracker** on iPhone and iPad, to save a chapter without the
  extension. It needs a sign-in, and the chapter joins the library when the app
  is next opened.

### On an e-ink Kindle

The [Kindle web library](docs/kindle.md) runs in the built-in browser with
JavaScript off. Pair with a phone, browse the synced library, open saved
chapters, review history and manually update bookmarks or reading status.
The library needs Wi-Fi and a Novel Tracker account.

## Supported Site Profiles

See the [site feature matrix](docs/site-support.md) for automatic progress,
chapter history, new chapter checks, book covers and known limitations.

Novel Tracker includes site-specific parsers for:

- Royal Road
- Patreon
- Wuxiaworld
- NovelBin
- ScribbleHub
- Creative Novels
- Light Novels Translations
- Shin Translations
- Chikari
- Archive of Our Own
- Wattpad
- Webnovel
- NovelFire
- NovelFull
- ReadNovelFull
- Honeyfeed
- Re:Library
- Konkon
- FanFiction.net
- Tapas
- SpaceBattles
- Sufficient Velocity
- The Wandering Inn
- Syosetu
- Kakuyomu
- WEBTOON
- FreeWebNovel.net
- FreeWebNovel.com
- Novel Phoenix
- Vanish Into Fiction
- Fringe Capybara
- Vanilla Muse Novels
- BornToBeNovel
- Fenrir Realm
- Peaches at Dusk
- Jadefish Translation
- WTR-LAB
- Chrysanthemum Garden
- Boti Translation
- Empire Novel

Other sites fall back to generic page metadata and can still be saved manually.
[Chapter discovery](docs/chapter-catalog.md) supports twenty public sources.
Direct checks are the default. Signed-in readers can opt into shared
checks in **Settings**. Unread counts are computed on the device.

Each supported page loads only its matching site parser. The daily workflow
checks public samples and reports chapter boundaries and source availability.
See the [site adapter guide](src/sites/README.md) and [per-site tests](tests/sites/).

NovelUpdates is useful for discovery, but it is not treated as a reading source
because it indexes releases rather than hosting chapters.

## Support

Visit [Novel Tracker Support](https://novel.bghimire.com/support/) for setup help and troubleshooting.
For private help, email [bghimire.studio+noveltracker@gmail.com](mailto:bghimire.studio+noveltracker@gmail.com).

## Privacy Policy

The full privacy policy and data-handling details are maintained in the documentation: see [docs/privacy-policy.md](docs/privacy-policy.md).

## Architecture

The [system map](docs/platform-architecture.md#system-map) shows how the
extension, the Apple app and the cloud fit together, and what each one stores.
The [engineering diagrams](docs/engineering-diagrams.md) follow a chapter
from capture to storage, sync and the widget. They also cover the database,
deployment and release workflows, with links to source and tests.

## Repository Layout

```text
src/
  manifest.json               Base manifest; build.mjs adds the per-site entries and rewrites per target
  popup.html / popup.js       Save the active chapter (a thin client of background.js)
  options.html / options.js   Library page, and Settings at #settings: backup, account, preferences
  background.js               Service worker: the only writer of library state
  content-script.js           Reports chapter progress from supported sites
  sites/                      One folder per supported site; how to add one: src/sites/README.md
    index.js                  The site registry everything per-site is derived from
    <id>/site.js              Name, hosts, identity rules and backend policy
    <id>/parser.js            Page metadata and chapter boundaries
    <id>/chapters.js          Optional public chapter discovery and ordering
  lib/
    extension-api.js          chrome/browser namespace shim
    parser-core.js            Parsing helpers and the rule-set interpreter for site parsers
    page-metadata.js          Extracts title/chapter/home URL from a page
    site-parser-files.js      Parser load order shared by the popup and manifest
    new-chapters.js           Polls each site's new-chapters source
    storage.js                Library reads and mutations; one storage key per novel
    reading-stats.js          Streaks and chapter counts for the stats row
    sync-core.js              CRDT: HLC clocks, field-level LWW, tombstones
    sync-client.js            Transport-neutral client for /v1/sync
    sync-service.js           Sync orchestration, queues, sync status meta
    sync-policy.js            Server-side clock clamping rules
    auth.js                   OAuth PKCE sign-in, token refresh, account state
    auth-platform.js          Per-browser identity/redirect adapters
    platform-http.js          fetch, routed through native messaging on Safari
    safari-native-messaging.js
    config.js                 API/issuer endpoints, swapped for local builds
server/
  index.js                    Fastify sync API (see docs/sync-api.md)
  Dockerfile
safari-native/                Swift sources for the Apple app
  LibraryHost.swift           Runs the extension's library page in the Library tab
  app-bridge.js               Stands in for the WebExtension API there
  SharedStores.swift, ReadingSnapshot.swift, SharedSaves.swift
                              Shared keychain items; see docs/platform-architecture.md
  SafariWebExtensionHandler.swift  Native side of the Safari extension
  Widget/                     Continue reading widget
  Share/                      iPhone and iPad share menu
infra/                        Compose stacks, Keycloak realms, backup units
scripts/
  build.mjs                   Builds dist/, dist-firefox/, dist-safari/
  package-*.mjs|.sh           Store packaging per target
  share-page.mjs              Builds the share menu's page reader from the site parsers
  apple-app-targets.rb        Adds the library, widget and share menu to the Xcode project
  publish-*.mjs               Automated store uploads (used by CI)
  e2e-stack.mjs               Brings the local API + Keycloak stack up/down
  brand.mjs, brand-safari.mjs, generate-icons.mjs
  generate-store-assets.mjs, capture-appstore-screenshots.mjs
  deploy-vps.sh, backup-vps.sh, configure-keycloak.sh
tests/                        node:test unit suites (npm test)
  e2e/                        Playwright specs against the real extension
docs/                         Architecture, sync API, release, operations
```

## Artwork and screenshots

The [vector artwork](scripts/brand.mjs) drives the browser icons, library, popup,
Safari app catalogs and promotion tiles. Run `npm run icons` after editing it.
The extension build also regenerates the four manifest sizes. Safari packaging
renders each Apple slot at native resolution, with a square opaque iOS master.

Run `npm run assets:all` on a Mac for a fresh capture. Inspect
`build/listing/gallery.html`, then run `npm run store:approve` to copy
the reviewed images and their checksums into `store-assets/`. Commit
those files with the UI change. This command only updates local files.
See the [capture guide](.claude/skills/app-store-screenshots/SKILL.md)
for simulator setup and the optional manual Actions workflow.

Run `npm run store:bundle` on any supported development host to verify the
committed images and assemble the gallery and Chrome ZIP without a simulator.
PRs also run `npm run store:layouts` against the packaged extension in
Chromium, checking desktop and both Duo displays in both orientations.
Releases use the same committed files. See the
[listing approval and recovery guide](docs/release.md#review-and-recover-listing-assets).

For design work, `npm run store:assets` renders SVGs, PNGs and a contact
sheet under `build/brand/`. The optional `store:desktop:preview` and
`store:duo:preview` commands capture browser previews after a build.

## Development and Local Testing

Development, build, packaging, and platform-specific testing instructions (including Safari macOS and iOS) have moved to the documentation: see [docs/development.md](docs/development.md).

The server stack uses the shared Docker contract:

```bash
make local-up
make local-test
make local-down
make staging-test
make production-validate
```

Only the API is published as a Docker image. Chrome, Firefox, and Safari
packages are tested in Actions and delivered directly to their stores.

## Load Locally In Chrome Or Edge

1. Run `npm run build`.
2. Open `chrome://extensions` or `edge://extensions`.
3. Enable Developer Mode.
4. Choose `Load unpacked`.
5. Select the generated `dist/` folder.
6. After code or manifest changes, click `Reload` on the unpacked extension.

## Versioning

`package.json`'s `version` is the single release identity across all four
stores (Chrome, Firefox, Safari macOS, Safari iOS) — bump it with `npm
version patch|minor|major`, never by hand. Apple additionally needs a
separate, always-increasing build number, which is derived automatically
and never touched by hand either. See [AGENTS.md](AGENTS.md) and
[docs/release.md](docs/release.md) for the full convention and release
process.

## Release Readiness

Routine releases follow [docs/release.md](docs/release.md): a version bump
merged through the `PR Gate`, immutable candidate artifacts, and one manual
approval before the stores are contacted.

Before approving a public store release, confirm:

- Popup can save the active chapter.
- Auto-update advances a tracked novel after navigating to the next matching chapter.
- Library page can search, sort, edit, delete, open chapters, and show history.
- Export JSON downloads a backup.
- Import JSON merges a backup and skips blank entries.
- Sign in succeeds and the account row shows the signed-in email.
- A novel saved while signed in appears after a sign-out/sign-in round trip.
- Signing in on a second profile converges both libraries on the same state.
- **Delete account** removes the remote identity and synchronized data while
  leaving the local library intact.
- Sign out returns the account row to its signed-out state.
- Privacy disclosure in this README matches actual behavior.

## Initial Chrome Web Store Setup

1. Register a Chrome Web Store developer account if needed.
2. Run `npm run package:webstore` for the first manual listing setup.
3. Open the Chrome Developer Dashboard.
4. Add a new item and upload the ZIP from `release/`.
5. Fill in the Store listing:
   - Name: `Novel Tracker`
   - Summary: `Track web novel reading progress and reopen the chapter where you stopped.`
   - Category: `Productivity`
   - Language: English
   - Visibility: Public
   - Support/contact URL: GitHub repository or personal site contact page
   - Privacy policy URL: this README on GitHub
6. Complete the Privacy practices tab:
   - Disclose local handling of website URLs/page metadata used for reading progress.
   - Certify Limited Use.
   - Disclose optional account authentication and encrypted cloud synchronization.
   - State that local-only use remains available without signing in.
   - Do not claim analytics, ads, or sale/sharing of customer data.
7. Upload screenshots of the popup and library page.
8. Submit the initial listing for review and configure the guarded publisher in
   [docs/release/chrome.md](docs/release/chrome.md). Routine releases then use
   the verified workflow artifact rather than a local rebuild.

## Cross-platform and optional sync

- Chrome/Edge, Firefox desktop/Android, and Safari builds share the same storage,
  parser, mutation, and merge modules.
- Local-only operation is the default. No library data is transmitted until the
  reader chooses a sign-in provider.
- Firefox declares synchronization data categories as optional and requests
  consent at the sign-in gesture.
- Safari supports macOS 12 or later, iOS and iPadOS. Sign in
  with Google or Apple from the containing app before using cloud sync on
  iOS/iPadOS. The app and extension share the session through the system
  Keychain.
- The app and the Safari extension each keep their own copy of the library.
  Changes travel between them through the account, as between any two browsers.
- See [platform architecture](docs/platform-architecture.md) for the shared-domain boundary, [release instructions](docs/release.md) for browser-specific build and testing steps, and [operations](docs/operations.md) for deployment, backup, and restore procedures.

## Limitations

- Metadata extraction varies by site and may require manual correction.
- Some sites block extension or automation-based page inspection.
- Safari OAuth behavior still requires verification in the generated Xcode
  project on a physical iPhone/iPad before App Store submission.
- Signed-store and physical-device checks remain manual release-candidate gates.
