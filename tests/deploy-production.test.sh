#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/remote/deploy-production.sh
source "$ROOT_DIR/scripts/remote/deploy-production.sh"

TRACE_FILE="$(mktemp)"
PUBLIC_RESULT=0
trap 'rm -f "$TRACE_FILE"' EXIT
trace() { printf '%s\n' "$1" >>"$TRACE_FILE"; }
validate_inputs() { trace validate; }
acquire_lock() { trace lock; }
check_kindle_readers() { trace scan; }
prepare_release() { trace prepare; }
create_recovery_point() { trace recovery; }
deploy_release() { trace deploy; }
wait_for_health() { trace health; }
install_route() { trace route; }
verify_public() { trace public; return "$PUBLIC_RESULT"; }
show_status() { trace status; }
announce_success() { trace success; }
rollback_release() { trace rollback; }

# Rejecting a candidate must happen before changing any production files.
(
  check_kindle_readers() { trace scan; return 1; }
  if main; then echo "A failed Kindle scan allowed deployment" >&2; exit 1; fi
  diff -u <(printf '%s\n' validate lock scan) "$TRACE_FILE"
)

# Exercise the real helper in main's conditional, where errexit is disabled.
(
  PUBLIC_RESULT=0
  configure_identity() { trace identity; }
  sudo() {
    calls=$((calls + 1))
    trace "$calls"
    [[ "$calls" != "$failure" ]]
  }
  for failure in {1..6}; do
    : >"$TRACE_FILE"
    calls=0
    if main; then echo "Service operation $failure did not abort deployment" >&2; exit 1; fi
    [[ "$calls" == "$failure" ]]
    diff -u <(printf '%s\n' "$failure" rollback) <(tail -2 "$TRACE_FILE")
  done
)
: >"$TRACE_FILE"

configure_services() { trace configure; }
main
diff -u <(printf '%s\n' validate lock scan prepare recovery deploy health configure route public status success) "$TRACE_FILE"

: >"$TRACE_FILE"
PUBLIC_RESULT=1
if main; then
  echo "Expected public verification failure." >&2
  exit 1
fi
diff -u <(printf '%s\n' validate lock scan prepare recovery deploy health configure route public rollback) "$TRACE_FILE"

# Exercise the real scan lifecycle without a production Docker daemon.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  PREVIOUS_IMAGE=previous
  API_IMAGE=candidate
  offline_registry() {
    case "$*" in
      *"previous node"*) echo '[["old",true]]' ;;
      *"candidate node server/kindle/probe.js plan") cat >/dev/null; echo "$plan_result" ;;
      *) return 1 ;;
    esac
  }
  scan_compose() {
    trace "$1"
    if [[ "$1" == exec ]]; then
      [[ "$(cat)" == '[["old",true]]' ]] || return 1
    fi
    [[ "$1" != "$failed_step" ]]
  }
  : >"$TRACE_FILE"
  plan_result='[]'
  failed_step=""
  check_kindle_readers
  test ! -s "$TRACE_FILE"
  plan_result='["new"]'
  for failed_step in up exec down ""; do
    : >"$TRACE_FILE"
    if check_kindle_readers; then
      [[ -z "$failed_step" ]] || exit 1
    else
      [[ -n "$failed_step" ]] || exit 1
    fi
    if [[ "$failed_step" == up ]]; then
      diff -u <(printf '%s\n' up down) "$TRACE_FILE"
    else
      diff -u <(printf '%s\n' up exec down) "$TRACE_FILE"
    fi
  done
)

: >"$TRACE_FILE"
# main calls recovery in a conditional, which suppresses Bash errexit.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  compose() { echo postgres; }
  sudo() { trace "$3"; [[ "$3" != novel-tracker-backup.service ]]; }
  if create_recovery_point; then exit 1; fi
  diff -u <(echo novel-tracker-backup.service) "$TRACE_FILE"
  compose() { return 1; }
  if create_recovery_point; then exit 1; fi
)
: >"$TRACE_FILE"

(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  hash=old
  compose() {
    case "$*" in
      "ps -q postgres") echo db ;;
      "config --hash postgres") echo "postgres $hash" ;;
      "config --images postgres") echo postgres-image ;;
      *) trace "$*" ;;
    esac
  }
  sudo() {
    if [[ "$2" == inspect ]]; then echo "old image"; else echo image; fi
  }
  drain_before_database_change
  test ! -s "$TRACE_FILE"
  hash=new
  deploy_release
  diff -u <(printf '%s\n' 'pull api keycloak postgres' 'stop -t 30 api keycloak' 'up -d --no-build') "$TRACE_FILE"
)

# The first rollback must recover the original non-optimized command and
# provider mount as well as the old API image, without restarting on backup failure.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  : >"$TRACE_FILE"
  APP_DIR=/example
  PREVIOUS_IMAGE=old-api
  PREVIOUS_KEYCLOAK=old-keycloak
  PREVIOUS_ISSUER=https://old
  KEYCLOAK_RETIRED=1
  sudo() { trace "$*"; }
  set_env() { trace "$*"; }
  restore_release_config
  diff -u <(printf '%s\n' 'cp /example/compose.yml.previous /example/compose.yml' \
    'cp /example/compose.production.yml.previous /example/compose.production.yml' \
    'KEYCLOAK_ISSUER https://old' 'NOVEL_API_IMAGE old-api' 'NOVEL_KEYCLOAK_IMAGE old-keycloak') "$TRACE_FILE"
)

# Retiring Keycloak must never touch it until the new release is public. A
# failed release goes back to the Keycloak that is still running.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  validate_inputs() { :; }
  acquire_lock() { PREVIOUS_IMAGE=old-api PREVIOUS_ISSUER=https://old KEYCLOAK_RETIRED=1; }
  check_kindle_readers() { :; }
  prepare_release() { :; }
  create_recovery_point() { :; }
  check_sync_revision() { :; }
  drain_before_database_change() { :; }
  configure_identity() { trace identity; }
  show_status() { :; }
  announce_success() { :; }
  set_env() { trace "$1 $2"; }
  sudo() { case "$*" in *vps-route*) grep -o 'reverse_proxy novel-auth\|invalid_grant' >>"$TRACE_FILE" ;; *keycloak*|*apple-secret*) trace "$*" ;; esac; }
  compose() { case "$1" in exec|up) ;; *) trace "$*" ;; esac; }
  verify_public() { return "$public"; }
  STAGE_DIR="$ROOT_DIR/deploy" ROUTE_TEMPLATE="$ROOT_DIR/deploy/novel-tracker.caddy.template"

  : >"$TRACE_FILE"
  public=0
  main
  diff -u <(printf '%s\n' 'pull api postgres' invalid_grant \
    'systemctl disable --now novel-tracker-apple-secret.timer' '--profile keycloak stop -t 30 keycloak') "$TRACE_FILE"

  : >"$TRACE_FILE"
  public=1
  restore_release_config() { KEYCLOAK_RETIRED=""; trace "restore"; }
  if main; then exit 1; fi
  diff -u <(printf '%s\n' 'pull api postgres' invalid_grant restore 'pull api' 'reverse_proxy novel-auth') "$TRACE_FILE"
)

# The API and Better Auth move together, in both directions. Only the sign-in
# service restarts, never its database.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  SYNC_OVERLAY=/example/compose.sync.yml
  SYNC_PREVIOUS=/example/compose.sync.yml.previous
  PREVIOUS_IMAGE=old-api
  BETTER_AUTH_IMAGE=new-auth
  BETTER_AUTH_ENV="$(mktemp)"
  ENV_FILE="$(mktemp)"
  echo BA_ISSUER_IMAGE=old-auth >"$BETTER_AUTH_ENV"
  drain_before_database_change() { :; }
  keycloak_ready() { :; }
  compose() { [[ "$1" == exec ]] || trace "api $*"; }
  better_auth_compose() { trace "auth $(cat "$BETTER_AUTH_ENV") $*"; }
  sudo() { case "$1" in sed|grep|tee) "$@" ;; esac; }
  set_env() { sed "s#^$1=.*#$1=$2#" "$ENV_FILE" >"$ENV_FILE.next"; mv "$ENV_FILE.next" "$ENV_FILE"; }
  : >"$TRACE_FILE"
  prepare_better_auth
  deploy_release
  rollback_release
  diff -u <(printf '%s\n' 'api pull api keycloak postgres' \
    'auth BA_ISSUER_IMAGE=new-auth pull auth' 'auth BA_ISSUER_IMAGE=new-auth up -d --no-deps auth' 'api up -d --no-build' \
    'api pull api' 'auth BA_ISSUER_IMAGE=old-auth up -d --no-deps auth' 'api up -d --no-build') "$TRACE_FILE"
  rm -f "$BETTER_AUTH_ENV" "$ENV_FILE"
)

# Reject an unhealthy worker or an API that isn't serving the reader.
(
  # shellcheck source=scripts/remote/deploy-production.sh
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  sudo() { return 0; }
  sleep() { :; }
  compose() { [[ "$1" != exec || "$renderer" == healthy ]]; }
  renderer=unavailable
  if wait_for_health; then exit 1; fi
  renderer=healthy
  wait_for_health

  VERIFY_PUBLIC_DEPLOYMENT=1
  RELEASE_SHA=abc
  curl() {
    case "${!#}" in
      */ready) echo '{"commit":"abc"}' ;;
      */kindle) printf 'HTTP/2 200\r\nX-Kindle-Engine: %s\r\n\r\n' "$engine" ;;
      *) return 0 ;;
    esac
  }
  engine=lightpanda-disabled
  if verify_public; then exit 1; fi
  engine=lightpanda
  verify_public
)

# Apple provider bootstrap is part of the immutable API image and the remote
# deployment installs, runs, and schedules it. These assertions keep a future
# deployment refactor from silently dropping one side of that contract.
grep -Fq 'scripts/rotate-apple-secret.mjs ./scripts/rotate-apple-secret.mjs' "$ROOT_DIR/server/Dockerfile"
grep -Fq 'apk upgrade --no-cache' "$ROOT_DIR/server/Dockerfile"
grep -Fq 'rm -rf /root/.npm /usr/local/lib/node_modules/npm' "$ROOT_DIR/server/Dockerfile"
grep -Fq '!scripts/rotate-apple-secret.mjs' "$ROOT_DIR/.dockerignore"
grep -Fq 'novel-tracker-apple-secret.service' "$ROOT_DIR/scripts/deploy-vps.sh"
grep -Fq 'install-keycloak-apple-provider.sh' "$ROOT_DIR/scripts/build-keycloak.sh"
grep -Fq 'kc.sh build --db=postgres' "$ROOT_DIR/keycloak/Dockerfile"
grep -Fq 'start --optimized --import-realm' "$ROOT_DIR/compose.yml"
grep -Fq 'JAVA_OPTS_KC_HEAP: "-Xms128m -Xmx512m"' "$ROOT_DIR/compose.yml"
if grep -q '/opt/keycloak/providers/' "$ROOT_DIR/compose.production.yml"; then exit 1; fi
grep -Fq 'systemctl start novel-tracker-apple-secret.service' "$ROOT_DIR/scripts/remote/deploy-production.sh"
grep -Fq 'systemctl enable --now novel-tracker-apple-secret.timer' "$ROOT_DIR/scripts/remote/deploy-production.sh"
grep -Fq 'systemctl start novel-tracker-backup-verify.service' "$ROOT_DIR/scripts/remote/deploy-production.sh"
grep -Fq 'compose --project-name novel-tracker' "$ROOT_DIR/infra/novel-tracker-apple-secret.service"
grep -Fq 'https://meciopmpdehijfmbgbagndgknlmbmjoa.chromiumapp.org/oauth2' "$ROOT_DIR/scripts/configure-keycloak.sh"

for file in novel-monitor.py novel-tracker-monitor.service novel-tracker-monitor.timer better-auth.yaml \
  better-auth-init-db.sh refresh-better-auth-apple.sh novel-better-auth-apple.service novel-better-auth-apple.timer; do
  grep -Fq "$file" "$ROOT_DIR/scripts/deploy-vps.sh"
  grep -Fq "$file" "$ROOT_DIR/scripts/remote/deploy-production.sh"
done
grep -Fq 'systemctl enable --now novel-tracker-monitor.timer' "$ROOT_DIR/scripts/remote/deploy-production.sh"
echo "Remote deployment orchestration test passed."

# Deployment must preserve a configured pilot or stop before recreation.
(
  source "$ROOT_DIR/scripts/remote/deploy-production.sh"
  APP_DIR=/fixture
  PREVIOUS_IMAGE=previous
  compose() {
    if [[ "$1" == ps ]]; then echo fixture; else [[ "$matching" == yes ]]; fi
  }
  sudo() {
    case "$*" in
      "docker inspect"*) echo "$mount" ;;
      "test -f /etc/novel-better-auth/sync/rollout.json") [[ "$configured" == yes ]] ;;
      "test -s "*|"test -f "*|"cp "*) return 0 ;;
      *) return 1 ;;
    esac
  }
  mount=/app/server/index.js
  configured=no
  if select_sync_overlay; then exit 1; fi
  mount=/run/nt-sync/rollout.json
  if select_sync_overlay; then exit 1; fi
  configured=yes
  select_sync_overlay
  test "$SYNC_OVERLAY" = /fixture/compose.sync.yml
  test "$SYNC_PREVIOUS" = /fixture/compose.sync.yml.previous
  matching=no
  if check_sync_revision; then exit 1; fi
  matching=yes
  check_sync_revision
)
