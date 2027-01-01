#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: NOVEL_API_DOMAIN=... NOVEL_AUTH_DOMAIN=... NOVEL_API_IMAGE=... NOVEL_KEYCLOAK_IMAGE=... NOVEL_BETTER_AUTH_IMAGE=... $0 <deploy-user> <server-ip> [repo-url] [branch]"
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then usage; exit 0; fi
if [[ $# -lt 2 || $# -gt 4 ]]; then usage >&2; exit 1; fi

DEPLOY_USER="$1"
SERVER_IP="$2"
API_DOMAIN="${NOVEL_API_DOMAIN:-}"
AUTH_DOMAIN="${NOVEL_AUTH_DOMAIN:-}"
API_IMAGE="${NOVEL_API_IMAGE:-}"
KEYCLOAK_IMAGE="${NOVEL_KEYCLOAK_IMAGE:-}"
BETTER_AUTH_IMAGE="${NOVEL_BETTER_AUTH_IMAGE:-}"
RELEASE_SHA="${NOVEL_RELEASE_SHA:-}"
VERIFY_PUBLIC_DEPLOYMENT="${VERIFY_PUBLIC_DEPLOYMENT:-1}"

for domain in "$API_DOMAIN" "$AUTH_DOMAIN"; do
  [[ "$domain" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo "Novel Tracker domains must be valid DNS names." >&2; exit 1; }
done
[[ "$API_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$ ]] || { echo "NOVEL_API_IMAGE must be an immutable GHCR digest." >&2; exit 1; }
[[ "$KEYCLOAK_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+/novel-tracker-keycloak@sha256:[a-f0-9]{64}$ ]] || { echo "Expected an immutable Keycloak digest." >&2; exit 1; }
[[ "$BETTER_AUTH_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+/novel-tracker-better-auth@sha256:[a-f0-9]{64}$ ]] || { echo "Expected an immutable Better Auth digest." >&2; exit 1; }
[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo "NOVEL_RELEASE_SHA must be a full Git commit SHA." >&2; exit 1; }
[[ "$VERIFY_PUBLIC_DEPLOYMENT" =~ ^[01]$ ]] || { echo "VERIFY_PUBLIC_DEPLOYMENT must be 0 or 1." >&2; exit 1; }

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PAYLOAD_FILE="$(mktemp)"
REMOTE="${DEPLOY_USER}@${SERVER_IP}"
STAGE_DIR=""
cleanup() {
  rm -f "$PAYLOAD_FILE"
  if [[ "$STAGE_DIR" =~ ^/tmp/novel-deploy\.[A-Za-z0-9]{10}$ ]]; then
    ssh "$REMOTE" rm -rf -- "$STAGE_DIR" || echo "Could not clean $STAGE_DIR" >&2
  fi
}
trap cleanup EXIT
STAGE_DIR="$(ssh "$REMOTE" 'mktemp -d /tmp/novel-deploy.XXXXXXXXXX')"
[[ "$STAGE_DIR" =~ ^/tmp/novel-deploy\.[A-Za-z0-9]{10}$ ]] || { echo "Invalid staging directory" >&2; exit 1; }
chmod 0600 "$PAYLOAD_FILE"
printf '%s\n' "NOVEL_API_IMAGE=${API_IMAGE}" "NOVEL_KEYCLOAK_IMAGE=${KEYCLOAK_IMAGE}" \
  "NOVEL_BETTER_AUTH_IMAGE=${BETTER_AUTH_IMAGE}" "NOVEL_RELEASE_SHA=${RELEASE_SHA}" >"$PAYLOAD_FILE"

upload() { scp -q "$1" "${REMOTE}:${STAGE_DIR}/$2"; }

upload "$ROOT_DIR/scripts/monitor.py" novel-monitor.py
upload "$ROOT_DIR/infra/novel-tracker-monitor.service" novel-tracker-monitor.service
upload "$ROOT_DIR/infra/novel-tracker-monitor.timer" novel-tracker-monitor.timer
upload "$ROOT_DIR/compose.yml" novel-compose.yml
upload "$ROOT_DIR/compose.production.yml" compose.production.yml
upload "$ROOT_DIR/deploy/better-auth/api.yaml" compose.sync.yml
upload "$ROOT_DIR/deploy/better-auth/auth.yaml" better-auth.yaml
upload "$ROOT_DIR/deploy/better-auth/lab/init-db.sh" better-auth-init-db.sh
upload "$ROOT_DIR/scripts/refresh-better-auth-apple.sh" refresh-better-auth-apple.sh
upload "$ROOT_DIR/infra/novel-better-auth-apple.service" novel-better-auth-apple.service
upload "$ROOT_DIR/infra/novel-better-auth-apple.timer" novel-better-auth-apple.timer
upload "$ROOT_DIR/compose.kindle-scan.yml" compose.kindle-scan.yml
upload "$ROOT_DIR/infra/keycloak-realm.json" novel-keycloak-realm.json
upload "$ROOT_DIR/infra/novel-tracker-backup.service" novel-tracker-backup.service
upload "$ROOT_DIR/infra/novel-tracker-backup-verify.service" novel-tracker-backup-verify.service
upload "$ROOT_DIR/infra/novel-tracker-apple-secret.service" novel-tracker-apple-secret.service
upload "$ROOT_DIR/infra/novel-tracker-apple-secret.timer" novel-tracker-apple-secret.timer
upload "$ROOT_DIR/scripts/configure-keycloak.sh" novel-configure-keycloak.sh
upload "$ROOT_DIR/scripts/backup-vps.sh" novel-backup-vps.sh
upload "$ROOT_DIR/scripts/verify-backup.sh" novel-verify-backup.sh
upload "$ROOT_DIR/deploy/novel-tracker.caddy.template" novel-tracker.caddy.template
upload "$ROOT_DIR/deploy/novel-tracker.retired.caddy.template" novel-tracker.retired.caddy.template
upload "$ROOT_DIR/compose.keycloak-retired.yml" compose.keycloak-retired.yml
upload "$ROOT_DIR/scripts/remote/deploy-production.sh" novel-deploy-production.sh
upload "$PAYLOAD_FILE" novel-release.env

# The path is allocated remotely, then validated and expanded locally.
# shellcheck disable=SC2029
ssh "$REMOTE" \
  API_DOMAIN="$API_DOMAIN" AUTH_DOMAIN="$AUTH_DOMAIN" \
  VERIFY_PUBLIC_DEPLOYMENT="$VERIFY_PUBLIC_DEPLOYMENT" \
  bash "$STAGE_DIR/novel-deploy-production.sh"
