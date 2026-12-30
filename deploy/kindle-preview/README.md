# Kindle production trial

This deployment serves only `/kindle` and `/kindle/*` through a separate Fastify
process. The normal API, database schema, Keycloak and installed clients stay
on the current release. A fresh Kindle sign-in may be necessary. The normal
production deploy replaces the Caddy route and can end this trial. Do not
leave the preview running unused after the trial.

## Components

- `web` uses the running API image as its base and overlays the matching
  site registry and Kindle routes. It has database access and the public
  identity issuer. It runs no migrations or maintenance tasks.
- `renderer` accepts one active render, runs a fresh sandboxed Chromium as
  `pwuser` per request, and has only an internal Docker network. Its 384 MiB
  limit covers Node and Chromium. It receives a public chapter URL and no
  database or sign-in credentials. The project lockfile pins Playwright.
- `egress` tunnels HTTPS to adapter-approved hosts only. It rejects private
  network addresses and connects to the checked address. All three services
  run without published ports. Only `web` joins the shared Caddy network.

## Rebuild a trial

Use a private staging directory under `/opt/novel-tracker` with only
`package.json`, `package-lock.json`, `src`, `server/kindle` and
`deploy/kindle-preview` from this branch. The root checkout's restrictive
`.dockerignore` is for the normal API build. Keep the production env file
outside the build context. Check that the main API is still on the base
release for this branch. Follow the backup and restore checks in
[operations](../../docs/operations.md) before switching the route.

From the staging directory on the VPS, choose a unique `build` value.
The original trial used `87ba29e`, the reader commit before the preview
packaging. Playwright's [Docker instructions](https://playwright.dev/docs/docker)
describe its sandbox profile. Keep the profile and image versions aligned
with the lockfile. The sandbox also needs `SYS_CHROOT` after dropping the
default capability set.

```sh
set -eu
build=87ba29e
profile=deploy/kindle-preview/seccomp.json
curl -fsSL https://raw.githubusercontent.com/microsoft/playwright/v1.63.0/utils/docker/seccomp_profile.json | sudo tee "$profile" >/dev/null
echo "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849  $profile" | sha256sum -c -
base=$(sudo docker inspect novel-tracker-api-1 --format '{{.Config.Image}}')
for part in renderer web; do
  sudo docker build --build-arg API_IMAGE="$base" -f deploy/kindle-preview/Dockerfile --target "$part" -t "novel-kindle-$part:$build" .
done
preview_compose() {
  sudo READER_BUILD="$build" docker compose -p novel-kindle-preview --env-file /etc/novel-tracker/app.env -f deploy/kindle-preview/compose.yml "$@"
}
preview_compose up -d
sudo docker exec shared-caddy wget -qO- http://novel-kindle-preview:3000/ready
```

Verify actual public samples from the renderer network before routing.
Readiness checks reach the database and worker but cannot prove a source
will allow a request from the VPS. For example, Chikari returned HTTP 403
from the trial host.

## Traffic and rollback

Coordinate with the normal deploy lock `/tmp/vps-deploy-novel-tracker.lock`.
Preserve a copy of `/opt/shared-caddy/apps/novel-tracker.caddy` as
`previous.caddy`. In `preview.caddy`, insert only the following before
the API's existing catch-all reverse proxy. Leave authentication intact.

```caddy
@kindle path /kindle /kindle/*
reverse_proxy @kindle novel-kindle-preview:3000
```

Apply with `sudo /usr/local/bin/vps-route novel-tracker < preview.caddy`.
Check for `X-Kindle-Reader: whole-chapter` on the public library page,
the phone pairing screen, a 401 for an anonymous reader POST, and the
unchanged public API readiness commit.

To revert, first compare the installed route to `preview.caddy`. If identical,
restore with `sudo /usr/local/bin/vps-route novel-tracker < previous.caddy`.
If a later deployment updated the route, preserve its changes and only remove
the trial matcher and proxy if still present. Confirm the normal library and
API are healthy before running `preview_compose down`. This project has no
persistent volumes.
