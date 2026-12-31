#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch="$(mktemp -d)"
trap 'rm -f "$scratch/check"; rmdir "$scratch"' EXIT
xcrun swiftc -D SYNC_KEYCHAIN_TEST safari-native/SharedStores.swift tests/native/sync-keychain.swift -o "$scratch/check"
"$scratch/check"
