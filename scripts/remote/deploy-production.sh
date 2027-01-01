#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/novel-tracker}"
ENV_FILE="${ENV_FILE:-/etc/novel-tracker/app.env}"
STAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE_FILE="${RELEASE_FILE:-$STAGE_DIR/novel-release.env}"
ROUTE_TEMPLATE="${ROUTE_TEMPLATE:-$STAGE_DIR/novel-tracker.caddy.template}"
API_DOMAIN="${API_DOMAIN:-}"
AUTH_DOMAIN="${AUTH_DOMAIN:-}"
VERIFY_PUBLIC_DEPLOYMENT="${VERIFY_PUBLIC_DEPLOYMENT:-1}"
API_IMAGE=""
KEYCLOAK_IMAGE=""
PREVIOUS_KEYCLOAK=""
RELEASE_SHA=""
PREVIOUS_IMAGE=""
SYNC_OVERLAY=""
SYNC_PREVIOUS=""
# Set KEYCLOAK_RETIRED=1 in the environment file to run without Keycloak.
KEYCLOAK_RETIRED=""
PREVIOUS_ISSUER=""
BETTER_AUTH_DIR="${BETTER_AUTH_DIR:-/opt/novel-better-auth}"
BETTER_AUTH_ENV="${BETTER_AUTH_ENV:-/etc/novel-better-auth/compose.env}"
BETTER_AUTH_IMAGE=""
PREVIOUS_BETTER_AUTH=""

compose() {
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then set -- -f "$APP_DIR/compose.keycloak-retired.yml" "$@"; fi
  if [[ -n "$SYNC_OVERLAY" ]]; then set -- -f "$SYNC_OVERLAY" "$@"; fi
  sudo docker compose -p novel-tracker --env-file "$ENV_FILE" \
    -f "$APP_DIR/compose.yml" -f "$APP_DIR/compose.production.yml" "$@"
}

better_auth_compose() {
  sudo docker compose -p novel-better-auth --env-file "$BETTER_AUTH_ENV" -f "$BETTER_AUTH_DIR/auth.yaml" "$@"
}

set_env() {
  local key="$1" value="$2"
  if sudo grep -q "^${key}=" "$ENV_FILE"; then
    sudo sed -i "s#^${key}=.*#${key}=${value}#" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" | sudo tee -a "$ENV_FILE" >/dev/null
  fi
}

validate_inputs() {
  [[ "$API_DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
  [[ "$AUTH_DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
  [[ "$VERIFY_PUBLIC_DEPLOYMENT" =~ ^[01]$ ]]
  test -s "$RELEASE_FILE"
  test -s "$ROUTE_TEMPLATE"
  API_IMAGE="$(sed -n 's/^NOVEL_API_IMAGE=//p' "$RELEASE_FILE")"
  KEYCLOAK_IMAGE="$(sed -n 's/^NOVEL_KEYCLOAK_IMAGE=//p' "$RELEASE_FILE")"
  BETTER_AUTH_IMAGE="$(sed -n 's/^NOVEL_BETTER_AUTH_IMAGE=//p' "$RELEASE_FILE")"
  RELEASE_SHA="$(sed -n 's/^NOVEL_RELEASE_SHA=//p' "$RELEASE_FILE")"
  [[ "$API_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$ ]]
  [[ "$KEYCLOAK_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+/novel-tracker-keycloak@sha256:[a-f0-9]{64}$ ]]
  [[ "$BETTER_AUTH_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+/novel-tracker-better-auth@sha256:[a-f0-9]{64}$ ]]
  [[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]
}

acquire_lock() {
  exec 9>/tmp/vps-deploy-novel-tracker.lock
  flock 9
  sudo /usr/local/bin/vps-platform-check
  sudo test -f "$ENV_FILE" || {
    echo "Missing ${ENV_FILE} with production database and Keycloak secrets." >&2
    return 1
  }
  PREVIOUS_IMAGE="$(sudo sed -n 's/^NOVEL_API_IMAGE=//p' "$ENV_FILE")"
  KEYCLOAK_RETIRED="$(sudo sed -n 's/^KEYCLOAK_RETIRED=//p' "$ENV_FILE")"
  PREVIOUS_ISSUER="$(sudo sed -n 's/^KEYCLOAK_ISSUER=//p' "$ENV_FILE")"
}

keycloak_ready() {
  [[ "$KEYCLOAK_RETIRED" != 1 ]] || return 0
  sudo docker exec shared-caddy wget -qO- \
    "http://novel-auth:8080/realms/novel-tracker/.well-known/openid-configuration" </dev/null >/dev/null
}

offline_registry() {
  sudo docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges "$@"
}

scan_compose() {
  sudo env NOVEL_API_IMAGE="$API_IMAGE" docker compose -p novel-tracker-kindle-scan \
    -f "$STAGE_DIR/compose.kindle-scan.yml" "$@"
}

# The deployment lock serializes scans. Keep the candidate worker and its
# matching egress allowlist separate from the running reader and API.
check_kindle_readers() (
  local previous plan
  if [[ -n "$PREVIOUS_IMAGE" ]]; then
    previous="$(offline_registry --pull never "$PREVIOUS_IMAGE" node --input-type=module -e '
      import { SITES } from "./src/sites/index.js";
      console.log(JSON.stringify(SITES.map(s => [s.id, s.kindleReader?.enabled ?? null])));
    ')" || return 1
  elif sudo test -e "$APP_DIR/compose.production.yml"; then
    echo "Missing previous API image for Kindle comparison" >&2
    return 1
  else
    previous='"first-install"'
  fi
  plan="$(printf '%s' "$previous" | offline_registry -i "$API_IMAGE" node server/kindle/probe.js plan)" || return 1
  if [[ "$plan" == '[]' ]]; then
    echo "Kindle VPS · no new readers to check"
    return 0
  fi
  [[ -n "$plan" ]] || return 1
  trap 'scan_compose down --timeout 3 || exit 1' EXIT
  scan_compose up --wait --wait-timeout 60 --pull never --no-build || return 1
  printf '%s' "$previous" | scan_compose exec -T renderer node server/kindle/probe.js deploy
)

# Refuse to silently replace a manually mounted pilot. Convert it once
# under operator control before using the ordinary image deployment path.
select_sync_overlay() {
  local current mounts
  if [[ -n "$PREVIOUS_IMAGE" ]]; then
    current="$(compose ps -aq api)" || return 1
    if [[ -n "$current" ]]; then
      mounts="$(sudo docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$current")" || return 1
      if grep -Eq '^/app/(server|src)(/|$)|^/run/nt-pilot' <<<"$mounts"; then
        echo "Manual sync mounts detected. Complete the reviewed image transition first." >&2
        return 1
      fi
    fi
  fi
  if sudo test -f /etc/novel-better-auth/sync/rollout.json; then
    sudo test -s /etc/novel-better-auth/sync/signer.pem || return 1
    SYNC_OVERLAY="$APP_DIR/compose.sync.yml"
    if sudo test -f "$SYNC_OVERLAY"; then
      SYNC_PREVIOUS="$SYNC_OVERLAY.previous"
      sudo cp "$SYNC_OVERLAY" "$SYNC_PREVIOUS" || return 1
    fi
  elif grep -q '^/run/nt-sync/' <<<"${mounts:-}"; then
    echo "Missing active sync deployment manifest" >&2
    return 1
  fi
  if [[ "$KEYCLOAK_RETIRED" == 1 && -z "$SYNC_OVERLAY" ]]; then
    echo "Keycloak cannot be retired without an active Better Auth deployment." >&2
    return 1
  fi
}

check_sync_revision() {
  [[ -n "$SYNC_OVERLAY" ]] || return 0
  compose exec -T api node --input-type=module -e '
    import { readConfiguration } from "./server/sync-configuration.mjs";
    const { revision, operation } = readConfiguration();
    for (const url of ["http://127.0.0.1:3000/ready", "http://novel-better-auth:8081/better-auth/health"]) {
      const response = await fetch(url, {signal: AbortSignal.timeout(3000), redirect:"error"});
      const state = await response.json();
      if (!response.ok || !state.ok || state.syncRevision !== revision || state.syncMode !== operation) process.exit(1);
    }'
}

# The API and the issuer must run the same release. Both hash the supported
# app versions into the revision that they compare on every request.
prepare_better_auth() {
  PREVIOUS_BETTER_AUTH="$(sudo sed -n 's/^BA_ISSUER_IMAGE=//p' "$BETTER_AUTH_ENV")" || return 1
  sudo install -d -m 0755 "$BETTER_AUTH_DIR/lab" || return 1
  if sudo test -f "$BETTER_AUTH_DIR/auth.yaml"; then
    sudo cp "$BETTER_AUTH_DIR/auth.yaml" "$BETTER_AUTH_DIR/auth.yaml.previous" || return 1
  fi
  sudo install -m 0644 "$STAGE_DIR/better-auth.yaml" "$BETTER_AUTH_DIR/auth.yaml" || return 1
  sudo install -m 0755 "$STAGE_DIR/better-auth-init-db.sh" "$BETTER_AUTH_DIR/lab/init-db.sh" || return 1
  sudo install -m 0755 "$STAGE_DIR/refresh-better-auth-apple.sh" "$BETTER_AUTH_DIR/refresh-apple.sh" || return 1
  sudo install -m 0644 "$STAGE_DIR/novel-better-auth-apple.service" /etc/systemd/system/novel-better-auth-apple.service || return 1
  sudo install -m 0644 "$STAGE_DIR/novel-better-auth-apple.timer" /etc/systemd/system/novel-better-auth-apple.timer || return 1
  ENV_FILE="$BETTER_AUTH_ENV" set_env BA_ISSUER_IMAGE "$BETTER_AUTH_IMAGE"
}

prepare_release() {
  select_sync_overlay || return 1
  PREVIOUS_KEYCLOAK="$(sudo sed -n 's/^NOVEL_KEYCLOAK_IMAGE=//p' "$ENV_FILE")"
  # The first rollback also needs the previous command and provider mount.
  if [[ -n "$PREVIOUS_IMAGE" ]]; then
    for file in compose.yml compose.production.yml; do
      sudo cp "$APP_DIR/$file" "$APP_DIR/$file.previous"
    done
  fi
  sudo install -d -m 0755 "$APP_DIR" "$APP_DIR/infra" "$APP_DIR/scripts"
  sudo install -m 0644 "$STAGE_DIR/novel-monitor.py" "$APP_DIR/scripts/monitor.py"
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-monitor.service" /etc/systemd/system/novel-tracker-monitor.service
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-monitor.timer" /etc/systemd/system/novel-tracker-monitor.timer
  sudo install -m 0644 "$STAGE_DIR/novel-compose.yml" "$APP_DIR/compose.yml"
  sudo install -m 0644 "$STAGE_DIR/compose.production.yml" "$APP_DIR/compose.production.yml"
  sudo install -m 0644 "$STAGE_DIR/compose.keycloak-retired.yml" "$APP_DIR/compose.keycloak-retired.yml"
  if [[ -n "$SYNC_OVERLAY" ]]; then
    sudo install -m 0644 "$STAGE_DIR/compose.sync.yml" "$SYNC_OVERLAY"
    prepare_better_auth || return 1
  fi
  sudo install -m 0644 "$STAGE_DIR/novel-keycloak-realm.json" "$APP_DIR/infra/keycloak-realm.json"
  sudo install -m 0755 "$STAGE_DIR/novel-configure-keycloak.sh" "$APP_DIR/scripts/configure-keycloak.sh"
  sudo install -m 0755 "$STAGE_DIR/novel-backup-vps.sh" "$APP_DIR/scripts/backup-vps.sh"
  sudo install -m 0755 "$STAGE_DIR/novel-verify-backup.sh" "$APP_DIR/scripts/verify-backup.sh"
  sudo install -m 0755 "$STAGE_DIR/novel-deploy-production.sh" "$APP_DIR/scripts/deploy-production.sh"
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-backup.service" /etc/systemd/system/novel-tracker-backup.service
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-backup-verify.service" /etc/systemd/system/novel-tracker-backup-verify.service
  sudo systemctl daemon-reload
  set_env NOVEL_API_IMAGE "$API_IMAGE"
  set_env NOVEL_KEYCLOAK_IMAGE "$KEYCLOAK_IMAGE"
  set_env AUTH_HOST "$AUTH_DOMAIN"
  set_env AUTH_URL "https://${AUTH_DOMAIN}"
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then
    set_env KEYCLOAK_ISSUER ""
  else
    set_env KEYCLOAK_ISSUER "https://${AUTH_DOMAIN}/realms/novel-tracker"
  fi
  set_env KEYCLOAK_JWKS_URL ""
  # Both the API and the one-shot Apple rotation container reach Keycloak over
  # the private Compose network. This also makes the very first deployment
  # independent of whether the public Caddy route has been installed yet.
  set_env KEYCLOAK_ADMIN_URL "http://keycloak:8080"
  sudo chmod 0600 "$ENV_FILE"
}

create_recovery_point() {
  local running
  running="$(compose ps --status running --services)" || return 1
  if grep -qx postgres <<<"$running"; then
    sudo systemctl start novel-tracker-backup.service || return 1
    sudo systemctl start novel-tracker-backup-verify.service || return 1
  else
    echo "No existing database is running; skipping the pre-deployment recovery point."
  fi
}

restore_release_config() {
  [[ -n "$PREVIOUS_IMAGE" ]] || return 0
  local file
  for file in compose.yml compose.production.yml; do
    sudo cp "$APP_DIR/$file.previous" "$APP_DIR/$file" || return 1
  done
  if [[ -n "$SYNC_PREVIOUS" ]]; then
    sudo cp "$SYNC_PREVIOUS" "$SYNC_OVERLAY" || return 1
  else
    SYNC_OVERLAY=""
  fi
  if [[ -n "$PREVIOUS_BETTER_AUTH" ]]; then
    if sudo test -f "$BETTER_AUTH_DIR/auth.yaml.previous"; then
      sudo cp "$BETTER_AUTH_DIR/auth.yaml.previous" "$BETTER_AUTH_DIR/auth.yaml" || return 1
    fi
    ENV_FILE="$BETTER_AUTH_ENV" set_env BA_ISSUER_IMAGE "$PREVIOUS_BETTER_AUTH" || return 1
  fi
  # The failed release may be the one that retired Keycloak. It still runs.
  if [[ -n "$PREVIOUS_ISSUER" ]]; then
    KEYCLOAK_RETIRED=""
    set_env KEYCLOAK_ISSUER "$PREVIOUS_ISSUER" || return 1
  fi
  set_env NOVEL_API_IMAGE "$PREVIOUS_IMAGE" || return 1
  set_env NOVEL_KEYCLOAK_IMAGE "$PREVIOUS_KEYCLOAK"
}

rollback_release() {
  [[ -n "$PREVIOUS_IMAGE" ]] || return 0
  echo "Rolling Novel Tracker back to ${PREVIOUS_IMAGE}." >&2
  local retired="$KEYCLOAK_RETIRED"
  restore_release_config || return 1
  compose pull api || true
  drain_before_database_change || return 1
  if [[ -n "$PREVIOUS_BETTER_AUTH" ]]; then better_auth_compose up -d --no-deps auth || return 1; fi
  compose up -d --no-build || return 1
  local attempt
  for attempt in $(seq 1 30); do
    # The immediately previous production image can predate /ready. Its
    # liveness endpoint is the stable backward-compatible rollback contract.
    if sudo docker exec shared-caddy wget -qO- "http://novel-api:3000/health" </dev/null >/dev/null 2>&1 &&
      check_sync_revision &&
      keycloak_ready; then
      if [[ "$retired" != "$KEYCLOAK_RETIRED" ]]; then install_route || return 1; fi
      echo "Rollback is ready on ${PREVIOUS_IMAGE}." >&2
      return 0
    fi
    sleep 2
  done
  echo "Rollback image failed readiness verification." >&2
  return 1
}

# Keep the database available while Keycloak deregisters from JDBC discovery.
# An API-only update must not interrupt sign-in. Compose compares both the
# service config hash and image ID when deciding to recreate a container.
drain_before_database_change() {
  local current actual desired image
  current="$(compose ps -q postgres)" || return 1
  [[ -n "$current" ]] || return 0
  actual="$(sudo docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}}' "$current")" || return 1
  desired="$(compose config --hash postgres)" || return 1
  image="$(compose config --images postgres)" || return 1
  image="$(sudo docker image inspect -f '{{.Id}}' "$image")" || return 1
  if [[ "$actual" != "${desired#postgres } $image" ]]; then
    if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then compose stop -t 30 api || return 1
    else compose stop -t 30 api keycloak || return 1; fi
  fi
}

deploy_release() {
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then compose pull api postgres || return 1
  else compose pull api keycloak postgres || return 1; fi
  if [[ -n "$SYNC_OVERLAY" ]]; then better_auth_compose pull auth || return 1; fi
  drain_before_database_change || return 1
  # Its database keeps running. wait_for_health checks that both agree.
  if [[ -n "$SYNC_OVERLAY" ]]; then better_auth_compose up -d --no-deps auth || return 1; fi
  compose up -d --no-build
}

wait_for_health() {
  local attempt
  for attempt in $(seq 1 60); do
    if check_sync_revision && compose exec -T renderer busybox wget -qO- http://127.0.0.1:3090/ready </dev/null >/dev/null &&
      sudo docker exec shared-caddy wget -qO- "http://novel-api:3000/ready" </dev/null >/dev/null &&
      keycloak_ready; then
      return 0
    fi
    if [[ "$attempt" -eq 60 ]]; then
      compose logs --tail=100 postgres keycloak api renderer egress >&2 || true
      return 1
    fi
    sleep 2
  done
}

configure_identity() { "$APP_DIR/scripts/configure-keycloak.sh"; }

configure_services() {
  if [[ -n "$SYNC_OVERLAY" ]]; then
    sudo systemctl enable --now novel-better-auth-apple.timer || return 1
  fi
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then
    sudo systemctl daemon-reload || return 1
    sudo systemctl enable --now novel-tracker-monitor.timer || return 1
    return 0
  fi
  configure_identity || return 1
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-apple-secret.service" /etc/systemd/system/novel-tracker-apple-secret.service || return 1
  sudo install -m 0644 "$STAGE_DIR/novel-tracker-apple-secret.timer" /etc/systemd/system/novel-tracker-apple-secret.timer || return 1
  sudo systemctl daemon-reload || return 1
  sudo systemctl enable --now novel-tracker-monitor.timer || return 1
  # The timer's first calendar event may be weeks away. Start the oneshot now
  # so a missing provider is created on the first deployment and an existing
  # provider receives a fresh client secret on every later deployment.
  sudo systemctl start novel-tracker-apple-secret.service || return 1
  sudo systemctl enable --now novel-tracker-apple-secret.timer || return 1
}

install_route() {
  local template="$ROUTE_TEMPLATE"
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then template="$STAGE_DIR/novel-tracker.retired.caddy.template"; fi
  sed -e "s/{{NOVEL_API_DOMAIN}}/${API_DOMAIN}/g" \
    -e "s/{{NOVEL_AUTH_DOMAIN}}/${AUTH_DOMAIN}/g" "$template" | \
    sudo /usr/local/bin/vps-route novel-tracker
}

verify_public() {
  if [[ "$VERIFY_PUBLIC_DEPLOYMENT" == "1" ]]; then
    readiness="$(curl -fsS --retry 6 --retry-delay 5 "https://${API_DOMAIN}/ready")" &&
      grep -Fq "\"commit\":\"${RELEASE_SHA}\"" <<<"$readiness" &&
      curl -fsS --retry 3 -D - -o /dev/null "https://${API_DOMAIN}/kindle" |
        grep -i '^x-kindle-engine:[[:space:]]*lightpanda[[:space:]]*$' >/dev/null &&
      { [[ -z "$SYNC_OVERLAY" ]] || curl -fsS --retry 3 "https://${API_DOMAIN}/better-auth/health" >/dev/null; } &&
      verify_public_auth
  fi
}

verify_public_auth() {
  local realm="https://${AUTH_DOMAIN}/realms/novel-tracker"
  if [[ "$KEYCLOAK_RETIRED" == 1 ]]; then
    [[ "$(curl -sS --retry 3 -X POST -o /dev/null -w '%{http_code}' "$realm/protocol/openid-connect/token")" == 400 ]]
  else
    curl -fsS --retry 6 --retry-delay 5 "$realm/.well-known/openid-configuration" >/dev/null
  fi
}

# Last, so a failed release still has a running Keycloak to roll back to.
stop_retired_keycloak() {
  [[ "$KEYCLOAK_RETIRED" == 1 ]] || return 0
  # This timer only renews Keycloak's copy. Better Auth has its own.
  sudo systemctl disable --now novel-tracker-apple-secret.timer || return 1
  compose --profile keycloak stop -t 30 keycloak
}

show_status() { compose ps; }
announce_success() { echo "Novel Tracker deployed from an immutable API image."; }

main() {
  validate_inputs
  acquire_lock
  check_kindle_readers || return 1
  prepare_release
  if ! create_recovery_point; then restore_release_config; return 1; fi
  if ! deploy_release; then rollback_release; return 1; fi
  if ! wait_for_health; then rollback_release; return 1; fi
  if ! configure_services; then rollback_release; return 1; fi
  if ! install_route; then rollback_release; return 1; fi
  if ! verify_public; then rollback_release; return 1; fi
  stop_retired_keycloak || return 1
  show_status
  announce_success
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
