#!/usr/bin/env bash
# Rerun just the failed finalization job after store acceptance.
set -euo pipefail
tag="v${VERSION:?}"
ref="refs/tags/$tag"
if remote="$(git ls-remote --exit-code --tags origin "$ref")"; then
  if [[ "${remote%%[[:space:]]*}" != "${GITHUB_SHA:?}" ]]; then
    echo "Refusing to attach assets to $tag at another commit" >&2
    exit 1
  fi
else
  status=$?
  if [[ "$status" != 2 ]]; then exit "$status"; fi
  git push origin "${GITHUB_SHA:?}:$ref"
fi

assets=(release-candidate/release-manifest.json release-candidate/*/*.zip listing-backup.zip listing-results.json)
if gh release view "$tag" >/dev/null; then
  gh release upload "$tag" --clobber "${assets[@]}"
else
  gh release create "$tag" --verify-tag --title "Novel Tracker $VERSION" --generate-notes "${assets[@]}"
fi
