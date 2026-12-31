#!/usr/bin/env bash
# Disposable Compose project, isolated network and new keys. No published ports.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch="$(mktemp -d "${LAB_SCRATCH:-$PWD}/.deploy-check-XXXXXX")"
export BA_SECRET_DIR="$scratch"
project="nt-issuer-check-$(openssl rand -hex 6)"
export BA_EDGE_NETWORK="$project-edge"
export BA_ISSUER_IMAGE="${LAB_IMAGE:-nt-pr143-issuer:local}"
mkdir "$scratch/lab" "$scratch/sync"
cp lab/init-db.sh "$scratch/lab/"
cp auth.yaml "$scratch/"
for name in admin runtime auth; do openssl rand -hex 32 > "$scratch/$name"; chmod 0444 "$scratch/$name"; done
stack() { docker compose -p "$project" -f "$scratch/auth.yaml" "$@"; }
cleanup() {
  stack down -v --timeout 5
  docker network rm "$BA_EDGE_NETWORK" >/dev/null
  rm -f "$scratch"/{admin,auth,runtime,auth.yaml,lab/init-db.sh,sync/rollout.json}
  rmdir "$scratch"/{lab,sync} "$scratch"
}
docker network create --internal "$BA_EDGE_NETWORK" >/dev/null
trap cleanup EXIT
for mode in disabled verify-only enroll verify-only disabled; do
  node --input-type=module - "$mode" <<'JS'
import {generateKeyPairSync} from "node:crypto";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
const file = process.env.BA_SECRET_DIR+"/sync/rollout.json";
const verify = existsSync(file) ? JSON.parse(readFileSync(file)).verify :
  generateKeyPairSync("ec",{namedCurve:"P-256"}).publicKey.export({type:"spki",format:"pem"});
writeFileSync(file,JSON.stringify({operation:process.argv[2],cohort:{mode:"approved-v1",bindings:[]},verify}));
JS
  stack up -d --pull never --wait --wait-timeout 60 db
  stack up -d --pull never --no-deps --force-recreate --wait --wait-timeout 60 auth
  stack exec -T auth node --input-type=module - "$mode" <<'JS'
import assert from "node:assert/strict";
import {readConfiguration} from "../../server/sync-configuration.mjs";
const base = "http://127.0.0.1:8081/better-auth";
const state = await (await fetch(base+"/health")).json();
assert.equal(state.syncMode,process.argv[2]);
assert.equal(state.syncRevision,readConfiguration("issuer").revision);
assert.equal((await fetch(base+"/internal/owner-session",{method:"POST"})).status,404);
console.log("Validated",state.syncMode);
JS
done
