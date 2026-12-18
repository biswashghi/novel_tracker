---
name: app-store-screenshots
description: Capture App Store screenshots for iPhone (6.5"), iPad (13") and Mac into store-assets/app-store/{ios,ipad,macos}/. Use when asked to regrab, refresh, or recapture App Store / TestFlight / Safari screenshots after a design change.
---

# App Store screenshots

Output: `store-assets/app-store/{ios,ipad,macos}/NN-<shot>.jpg`, numbered in
upload order, 8 per platform, exact native sizes (no rescaling — App Store
Connect rejects anything else):

| Folder  | Slot in App Store Connect | Size      | Source                          |
| ------- | ------------------------- | --------- | ------------------------------- |
| `ios`   | iPhone 6.5" Display       | 1284×2778 | iPhone 14 Plus simulator        |
| `ipad`  | iPad 13" Display          | 2064×2752 | iPad Pro 13-inch (M5) simulator |
| `macos` | Mac                       | 2880×1800 | headless Chromium, 1440×900 @2x |

Everything is a real capture of the shipping UI (guideline 2.3.3 rejected the
old upscaled promo tiles). Demo content is invented — titles, covers, and
reading history come from `demoLibrary()` / `coverSvg()` in the script. Never
ship third-party cover art, site logos, or real novel pages (guideline 5.2.1).

For a clean run with all devices use `npm ci`, `bundle install`,
`npx playwright install chromium`, and `npm run assets:all`. The last command
builds the app, captures in a new folder under `build/`, and creates
`build/listing/gallery.html`. For unattended Duo capture see the helper
instructions below. CI pins Xcode 27.2 and verifies the helper checksums.
The **Store artwork and native screenshots** workflow is manual only.
For its output, extract the contents of the `listing-assets` artifact into
an empty `build/listing/` on the same commit.

Review `build/listing/gallery.html` and the remaining Duo images, then run
`npm run store:approve`. This replaces the tracked Apple and browser images,
both promo tiles and `store-assets/listing-sha256.json` from the local bundle.
Check the diff, run `npm run store:bundle`, then commit the reviewed files.
The approval command has no effect on GitHub environments or store publishing.

The following steps are for updating individual tracked examples. After
a partial refresh, run `npm run store:desktop:preview`, `npm run store:assets` and
`node scripts/listing-assets.mjs --fresh` to rebuild the review folder
from the Apple examples before reviewing and updating checksums.

## 1. Build

```bash
npm run build
npm run package:safari
xcodebuild -project "build/safari-xcode/Novel Tracker/Novel Tracker.xcodeproj" \
  -scheme "Novel Tracker (iOS)" -sdk iphonesimulator -configuration Debug \
  -derivedDataPath <scratch>/dd CODE_SIGNING_ALLOWED=NO build
```

The app build is only for the container-app shot (`08-app`); rebuild it when
`safari-native/` changes.

## 2. Scripted captures

```bash
export NOVEL_TRACKER_APP_PATH="<scratch>/dd/Build/Products/Debug-iphonesimulator/Novel Tracker.app"
node scripts/capture-appstore-screenshots.mjs --device=mac      # ~1 min
node scripts/capture-appstore-screenshots.mjs --device=iphone   # ~3 min
node scripts/capture-appstore-screenshots.mjs --device=ipad     # ~3 min
```

Run in the background; each device takes minutes. `--serve` serves the harness
pages at `http://localhost:8899/seed.html` for previewing in a browser.
`--keep-devices` leaves the simulator booted afterwards.

What the script handles (don't re-solve these):

- **Fresh simulators every run** use unique names and only this run's UUIDs
  for boot, capture and cleanup. Use `--keep-devices` for inspection.
- **iPhone, iPad and Mac slots 01–03** show Save, Continue, then new chapters. The capture
  harness loads the shipping popup in a bottom sheet on iPhone or a popover on larger screens.
  Safari's sheet presentation is simulated. Compare it with the extension
  on each platform before submission. The library uses separate before/after
  samples so the new chapter badge appears only in the third panel.
  `scripts/app-store-gallery.mjs` frames these captures in Chromium. If the
  library layout changes, check the button and badge crops at full size.
- **One Safari tab**: `openurl` opens a new tab per call, so it opens
  `seed.html` once and every page polls `/__shot` to follow the script.
- **Safari's first-run tip** is hidden with the global default
  `com.apple.TipKit.HideAllTips`.
- **Status bar** is pinned to 9:41, full signal, charged battery.
- **Safari is closed before the app shot** so no "◀ Safari" back link shows.
- Dark shots switch `simctl ui appearance dark` (Chromium `colorScheme` on Mac).

## 3. Verify

Run `npm run store:assets`. Look at every screenshot in
`build/brand/captures.jpg` for loading screens, Safari tips, clipping,
incorrect covers or stale UI. Inspect the native JPEGs at full size if needed.
The iPad and Mac Save shots use the shipping popup in a scripted
popover. Check their presentation against Safari on iPad before submission.

## iPhone Duo

Run `npm run store:duo:preview` after building the extension. The seven web
shots run on both displays at 3× in both orientations. These Chromium checks
fail on horizontal overflow or a missing first card. They go to
`build/duo-preview/` only. The native app shot requires a simulator.

For native captures, install a Duo-compatible runtime (iOS 27.1 or later)
and set `NOVEL_TRACKER_APP_PATH` as above. Use `npm run store:duo` for both
sets, or `npm run store:screenshots -- --include-duo` for every platform.
To repeat one display use `--device=duo-outer` or `--device=duo-inner`.

| Folder under store-assets/app-store | Device Hub pose | Native size |
| --- | --- | --- |
| duo-outer | Closed, portrait | 1398×2034 |
| duo-inner | Open, landscape | 2853×2007 |

Set the requested pose in Device Hub when prompted. For unattended runs
set `NOVEL_TRACKER_DUO_HINGE` to the absolute path of a trusted simulator
[hinge](https://github.com/artemnovichkov/hinge) executable. The script calls
it with `-d <disposable-device-uuid> closed` or `open`. This optional development
tool is never bundled. A black frame or a wrong size fails the capture.

Run `npm run store:assets` to review both native sets. Use the dedicated
duo-outer and duo-inner folders in the branding artifact for App Store Connect.
Fastlane groups both displays in one ten-image set. App Store releases
stage five captures from each display in the order defined by
`AppStoreRelease::DUO_ORDER`. Keep all sixteen captures for review. Check the
[Apple screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)
before submission.
