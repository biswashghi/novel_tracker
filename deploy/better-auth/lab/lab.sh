#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export BA_SECRET_DIR="$(mktemp -d "${LAB_SCRATCH:-$PWD}/.check-XXXXXX")"
cp init-db.sh "$BA_SECRET_DIR/init-db.sh"
project="nt-upgrade-$(openssl rand -hex 6)"

for name in admin runtime auth; do openssl rand -hex 32 > "$BA_SECRET_DIR/$name"; chmod 0444 "$BA_SECRET_DIR/$name"; done
export LAB_DB_PASSWORD="$(cat "$BA_SECRET_DIR/admin")"

node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from "node:fs";

const realm=JSON.parse(readFileSync("../../../infra/keycloak-realm.e2e.json"));
realm.users.push({...realm.users[0],username:"outside",email:"outside@example.org"});
writeFileSync(process.env.BA_SECRET_DIR+"/realm.json",JSON.stringify(realm));
JS
lab(){ docker compose -p "$project" -f lab.yaml "$@"; }
cleanup(){
  lab down --timeout 8 -v || echo "Disposable services need cleanup" >&2
  rm -f "$BA_SECRET_DIR"/{admin,auth,runtime,realm.json,init-db.sh}
  rmdir "$BA_SECRET_DIR"
}
trap cleanup EXIT
lab up -d --pull never --wait --wait-timeout 70 || { lab logs --tail 10 db;exit 1; }
for i in {1..60}; do
  if curl -fsS http://127.0.0.1:8793/realms/novel-tracker/.well-known/openid-configuration -o /dev/null 2>/dev/null; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:8793/realms/novel-tracker/.well-known/openid-configuration -o /dev/null || { lab logs --tail 8 keycloak;exit 1; }
echo "Disposable identity services ready"
node lab.mjs
