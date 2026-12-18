#!/usr/bin/env bash
# Run from the repository root with macOS, Xcode and Playwright installed.
set -euo pipefail
mkdir -p build
export NOVEL_TRACKER_CAPTURE_DIR
NOVEL_TRACKER_CAPTURE_DIR="$(mktemp -d "$PWD/build/capture.XXXXXX")"
if [[ -n "${NOVEL_TRACKER_VERSION_OVERRIDE:-}" ]]; then
  npm run build -- "--version-override=$NOVEL_TRACKER_VERSION_OVERRIDE"
else
  npm run build
fi
npm run package:safari
xcodebuild -quiet -project 'build/safari-xcode/Novel Tracker/Novel Tracker.xcodeproj' \
  -scheme 'Novel Tracker (iOS)' -configuration Debug -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
  -derivedDataPath build/capture-dd CODE_SIGNING_ALLOWED=NO build
export NOVEL_TRACKER_APP_PATH="$PWD/build/capture-dd/Build/Products/Debug-iphonesimulator/Novel Tracker.app"
npm run store:screenshots -- --include-duo
npm run store:desktop:preview
npm run store:assets
node scripts/listing-assets.mjs --fresh
