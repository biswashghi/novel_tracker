#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
context="$(mktemp -d)"
trap 'rm -rf "$context"' EXIT
# Only the Dockerfile and the verified public JAR enter the build context.
bash "$root/scripts/install-keycloak-apple-provider.sh" "$context"
cp "$root/keycloak/Dockerfile" "$context/"
docker build --tag "${1:-novel-tracker-keycloak:local}" "$context"
