#!/bin/bash
# Root on the VPS. Use the existing signer without exporting the Apple private key.
set -euo pipefail
umask 077
cd /etc/novel-better-auth/providers
tmp=$(mktemp .apple.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
docker exec -i novel-tracker-api-1 node --input-type=module > "$tmp" <<'JS'
import {createPublicKey} from "node:crypto";
import {jwtVerify} from "jose";
import {readAppleConfig, createAppleClientSecret, APPLE_ISSUER} from "./server/apple-client-secret.js";
try {
  const config = readAppleConfig();
  const clientId = "app.noveltracker.signin";
  if (!config.configured || config.servicesId !== clientId) throw Error();
  const clientSecret = await createAppleClientSecret(config, 30 * 86400);
  const {payload, protectedHeader} = await jwtVerify(clientSecret, createPublicKey(config.privateKey), {
    algorithms: ["ES256"], issuer: config.teamId, subject: clientId, audience: APPLE_ISSUER
  });
  if (protectedHeader.kid !== config.keyId || payload.exp - payload.iat !== 30 * 86400) throw Error();
  process.stdout.write(JSON.stringify({clientId, clientSecret, exp: payload.exp}));
} catch {
  console.error("Apple credential signing or verification failed");
  process.exitCode = 1;
}
JS
test -s "$tmp"
chmod 0444 "$tmp"
mv -f "$tmp" apple.json
