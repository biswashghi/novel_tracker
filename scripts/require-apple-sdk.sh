#!/usr/bin/env bash
# Fails a job that would build an App Store upload with an SDK older than
# Apple accepts. From April 2027, uploads need the iOS/iPadOS 27 SDK or later.
set -euo pipefail
minimum="${1:?Usage: require-apple-sdk.sh <minimum major SDK version>}"
xcodebuild -version
for sdk in iphoneos macosx; do
  version="$(xcrun --sdk "$sdk" --show-sdk-version)"
  if (( ${version%%.*} < minimum )); then
    echo "The $sdk SDK is $version; App Store uploads need $minimum or later. Select a newer Xcode (DEVELOPER_DIR)." >&2
    exit 1
  fi
  echo "$sdk SDK $version"
done
