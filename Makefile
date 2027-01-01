SHELL := /bin/bash
.DEFAULT_GOAL := local-up

POSTGRES_PASSWORD ?= novel-tracker-local-password
KEYCLOAK_ADMIN ?= admin
KEYCLOAK_ADMIN_PASSWORD ?= novel-tracker-local-admin-password
AUTH_URL ?= http://localhost:8793
KEYCLOAK_ISSUER ?= http://localhost:8793/realms/novel-tracker
KEYCLOAK_JWKS_URL ?= http://keycloak:8080/realms/novel-tracker/protocol/openid-connect/certs
# Account deletion removes the Keycloak user, so the API needs a service-account
# client with manage-users. Seeded by infra/keycloak-realm.e2e.json; the admin
# URL is container-internal for the same reason the JWKS URL is.
KEYCLOAK_ADMIN_URL ?= http://keycloak:8080
KEYCLOAK_ADMIN_CLIENT_ID ?= novel-tracker-admin
KEYCLOAK_ADMIN_CLIENT_SECRET ?= novel-tracker-e2e-admin-client-secret
export POSTGRES_PASSWORD KEYCLOAK_ADMIN KEYCLOAK_ADMIN_PASSWORD AUTH_URL KEYCLOAK_ISSUER KEYCLOAK_JWKS_URL KEYCLOAK_ADMIN_URL KEYCLOAK_ADMIN_CLIENT_ID KEYCLOAK_ADMIN_CLIENT_SECRET

NOVEL_UNPACKED_ID = $(shell node --input-type=module -e 'import { unpackedId } from "./scripts/unpacked-id.mjs"; console.log(unpackedId)')
NOVEL_ENV = env NOVEL_UNPACKED_ID="$(NOVEL_UNPACKED_ID)" POSTGRES_PASSWORD="$(POSTGRES_PASSWORD)" KEYCLOAK_ADMIN="$(KEYCLOAK_ADMIN)" KEYCLOAK_ADMIN_PASSWORD="$(KEYCLOAK_ADMIN_PASSWORD)" AUTH_URL="$(AUTH_URL)" KEYCLOAK_ISSUER="$(KEYCLOAK_ISSUER)" KEYCLOAK_JWKS_URL="$(KEYCLOAK_JWKS_URL)" KEYCLOAK_ADMIN_URL="$(KEYCLOAK_ADMIN_URL)" KEYCLOAK_ADMIN_CLIENT_ID="$(KEYCLOAK_ADMIN_CLIENT_ID)" KEYCLOAK_ADMIN_CLIENT_SECRET="$(KEYCLOAK_ADMIN_CLIENT_SECRET)"
LOCAL_COMPOSE = $(NOVEL_ENV) docker compose -p novel-tracker-local -f compose.yml -f compose.local.yml
STAGING_PROJECT ?= novel-tracker-staging
STAGING_COMPOSE = $(NOVEL_ENV) docker compose -p $(STAGING_PROJECT) -f compose.yml -f compose.staging.yml
PRODUCTION_COMPOSE = $(NOVEL_ENV) docker compose -p novel-tracker -f compose.yml -f compose.production.yml

.PHONY: local-up local-test local-down local-reset api-test staging-test package-test safari-test platform-test production-validate deployment-test

# CI supplies an immutable, already pulled image. Local stacks build the
# same recipe with Docker layer caching.
.PHONY: keycloak-image
keycloak-image:
	@if [[ -z "$${NOVEL_KEYCLOAK_IMAGE:-}" ]]; then bash scripts/build-keycloak.sh; fi

local-up: keycloak-image
	$(LOCAL_COMPOSE) up -d --build --wait

local-test: keycloak-image
	npm ci
	npm run test
	$(LOCAL_COMPOSE) up -d --build --wait
	npm run build:e2e
	npm run test:e2e

local-down:
	$(LOCAL_COMPOSE) down

local-reset:
	$(LOCAL_COMPOSE) down --volumes --remove-orphans

.PHONY: check-kindle-renderer
check-kindle-renderer:
	docker run --rm --init --network none --read-only --memory 256m \
	  --tmpfs /tmp:size=16m,noexec,nosuid,nodev --cap-drop ALL --security-opt no-new-privileges \
	  "$(NOVEL_API_IMAGE)" node server/kindle/renderer.js --check

# The full ephemeral stack (API image + Postgres + Keycloak): API contract
# tests, then the browser E2E suite against the same stack. STAGING_E2E=0
# stops after the API tests, which is all the API deploy pipeline needs.
STAGING_E2E ?= 1
staging-test: keycloak-image
	@set -uo pipefail; rm -f staging.log; \
	  cleanup() { $(STAGING_COMPOSE) down --volumes --remove-orphans; }; \
	  trap cleanup EXIT; \
	  status=0; \
	  build_flag=--build; \
	  if [[ -n "$${STAGING_NO_BUILD:-}" ]]; then build_flag=--no-build; fi; \
	  $(STAGING_COMPOSE) up -d $$build_flag --wait || status=$$?; \
	  if [[ $$status -eq 0 ]]; then curl --fail --silent --show-error http://127.0.0.1:$${NOVEL_API_STAGING_PORT:-8792}/ready >/dev/null || status=$$?; fi; \
	  if [[ $$status -eq 0 ]]; then curl --fail --silent --show-error --retry 60 --retry-delay 2 --retry-all-errors http://127.0.0.1:$${NOVEL_AUTH_STAGING_PORT:-8793}/realms/novel-tracker/.well-known/openid-configuration >/dev/null || status=$$?; fi; \
	  if [[ $$status -eq 0 ]]; then node scripts/check-keycloak.mjs || status=$$?; fi; \
	  if [[ $$status -eq 0 ]]; then npm run test:integration || status=$$?; fi; \
	  if [[ $$status -eq 0 ]]; then $(STAGING_COMPOSE) exec -T postgres psql -U novel_tracker -d novel_tracker -tAc "SELECT EXISTS (SELECT 1 FROM api_client_usage WHERE api_version = 'v1' AND client_platform = 'integration')::int" | grep -qx 1 || status=$$?; fi; \
	  if [[ $$status -eq 0 && "$(STAGING_E2E)" == 1 ]]; then npm run build:e2e || status=$$?; fi; \
	  if [[ $$status -eq 0 && "$(STAGING_E2E)" == 1 ]]; then npm run test:e2e || status=$$?; fi; \
	  if [[ $$status -eq 0 && "$(STAGING_E2E)" == 1 ]]; then \
	    version="$$(node -p "require('./dist/manifest.json').version")"; \
	    echo "SELECT EXISTS (SELECT 1 FROM api_client_usage WHERE api_version = 'v1' AND client_platform = 'chrome' AND client_version = :'version')::int" | \
	      $(STAGING_COMPOSE) exec -T postgres psql -U novel_tracker -d novel_tracker -v version="$$version" -tA | grep -qx 1 || status=$$?; \
	  fi; \
	  if [[ $$status -ne 0 ]]; then $(STAGING_COMPOSE) logs --no-color > staging.log 2>&1 || true; fi; \
	  exit $$status

api-test: STAGING_E2E = 0
api-test: staging-test

package-test:
	@set -euo pipefail; \
	  package="$(PACKAGE)"; \
	  if [[ -z "$$package" ]]; then \
	    version="$$(node -p "require('./package.json').version")"; \
	    package="release/novel-tracker-extension-$$version.zip"; \
	  fi; \
	  test -f "$$package"; \
	  unpacked="$$(mktemp -d "$${TMPDIR:-/tmp}/novel-tracker-package.XXXXXX")"; \
	  cleanup() { rm -rf -- "$$unpacked"; }; \
	  trap cleanup EXIT; \
	  unzip -q "$$package" -d "$$unpacked"; \
	  chmod -R a+rX "$$unpacked"; \
	  NOVEL_EXTENSION_DIR="$$unpacked" npm run test:e2e:package

.PHONY: native-library-test
native-library-test:
	@set -e; scratch="$$(mktemp -d)"; trap 'rm -rf -- "$$scratch"' EXIT; \
	  xcrun swiftc -module-cache-path "$$scratch/modules" -o "$$scratch/check" tests/native-library.swift \
	    safari-native/LibraryStore.swift safari-native/SharedStores.swift safari-native/ReadingSnapshot.swift; \
	  "$$scratch/check"

safari-test: native-library-test
	bash tests/sync-keychain.sh
	npm run package:safari
	set -e; project="build/safari-xcode/Novel Tracker/Novel Tracker.xcodeproj"; \
	  xcodebuild -project "$$project" -scheme "Novel Tracker (macOS)" -configuration Debug CODE_SIGNING_ALLOWED=NO build; \
	  xcodebuild -project "$$project" -scheme "Novel Tracker (iOS)" -configuration Debug -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

platform-test:
ifeq ($(shell uname -s),Darwin)
	$(MAKE) safari-test
else
	@echo "Safari compile check requires macOS; the protected PR gate runs it."
endif

production-validate:
	@set -o pipefail; $(PRODUCTION_COMPOSE) config --format json | python3 -B tests/monitor_test.py --compose
	@if $(PRODUCTION_COMPOSE) -f compose.keycloak-retired.yml config --services | grep -qx keycloak; then exit 1; fi
	$(MAKE) deployment-test

deployment-test:
	bash tests/deploy-production.test.sh

# Dedicated disposable stack, separate from staging and local development.
.PHONY: sync-benchmark
sync-benchmark: override STAGING_PROJECT := nt-perf-$(shell date +%s)
sync-benchmark: export NOVEL_API_IMAGE = $(or $(BENCHMARK_IMAGE),novel-tracker-api:benchmark)
sync-benchmark: export NOVEL_API_STAGING_PORT = 18792
sync-benchmark: export NOVEL_AUTH_STAGING_PORT = 18793
sync-benchmark: AUTH_URL = http://localhost:18793
sync-benchmark: KEYCLOAK_ISSUER = http://localhost:18793/realms/novel-tracker
sync-benchmark: keycloak-image
	@set -eu; \
	  compose() { $(STAGING_COMPOSE) -f compose.benchmark.yml "$$@"; }; \
	  trap 'compose down --volumes' EXIT; \
	  compose up -d $(if $(BENCHMARK_IMAGE),--no-build,--build) --wait; \
	  curl -fs --retry 60 --retry-delay 2 --retry-all-errors http://127.0.0.1:18793/realms/novel-tracker/.well-known/openid-configuration >/dev/null || exit 1; \
	  node scripts/benchmark-sync.mjs $(STAGING_PROJECT)
