# Testing locally (e2e)

The e2e suite loads the real packaged extension (not a mocked `chrome`
global) with Playwright, and for the sign-in/sync specs, exercises it against
the same Postgres + Keycloak + API services used in production
(`compose.yml` plus `compose.local.yml`) with throwaway local credentials.

## Quick start

The normal full gate is one command and always removes its test database:

```bash
npm run verify:full
```

The full gate also queries the npm advisory service, validates the exact Chrome
and Firefox ZIP contents, runs Firefox's AMO linter, and, on macOS, packages and
compiles both Safari targets. The protected PR gate always runs the Safari proof
on a macOS runner.

For interactive debugging, use the individual steps below.

```bash
# 1. Bring up Postgres + Keycloak (seeded with a local-only test realm/user
#    from infra/keycloak-realm.e2e.json) + the API, and wait for the realm
#    import to finish.
npm run e2e:stack:up

# 2. Build the extension against the local stack: writes dist/lib/config.js
#    pointing at http://localhost:8792 / :8793 instead of production
#    (scripts/build.mjs --env=local).
npm run build:e2e

# 3. Run the suite.
npm run test:e2e

# 4. Tear the stack down when you're done.
npm run e2e:stack:down
```

The seeded test account is `e2e-tester@example.com` / password
`novel-tracker-e2e-password` (`infra/keycloak-realm.e2e.json`) — a throwaway
account in a throwaway realm that isn't connected to Google or to the
production Keycloak realm.

If you only want the local-only specs (no sign-in/sync), `npm run build`
(the normal production-pointed build) is enough — skip steps 1 and 2 and use
`npm run build && npm run test:e2e:package`.

## Adding and changing tests

For a regression, start with a failing example. Put normalization and ordering
in the module's unit tests, transaction and recovery checks in the PostgreSQL
suite, and interactions with the popup, service worker, or rendered Kindle
forms in Playwright. Use named rows when only the input and expectation vary.
For example, a new sort mode needs a unique expected permutation in
`tests/library-sort.test.mjs`. Make each row independently runnable.

- Build a fresh library with `useLocalLibrary()` or `fixtureLibrary()`.
  Use controlled times for expiry tests. Preserve the order of writes, reads,
  and retries in race tests.
- Use `readerFixture(site)` from `tests/sites/reader-fixture.js` for URLs and
  records. Each site's parser test supplies its own DOM to `checkReader`,
  including extra expected metadata as needed. Use `checkSerial` for delayed
  content and `checkChapterSource` for complete two-chapter indexes and named
  malformed variants. Leave special cases with that site's fixtures.
- The adapter suite checks routing. The parity suite checks saved destinations,
  Kindle actions, and widget behavior. For an intentional identity change, run
  `UPDATE_IDENTITY_PINS=1 node --test tests/identity-pins.test.mjs`, review
  `git diff -- tests/fixtures/identity-pins.json`, then rerun without the flag.
  Adding a site should leave all prior inputs and decisions intact.
- Use the Playwright fixtures in `tests/e2e/fixtures/` for sign-in, chapter
  pages, popup saves, library navigation, badges, and Kindle pairing. Request
  `deviceA` and `deviceB` for independent Chromium profiles. Keep account
  deletion on its dedicated disposable identity. Exercise real controls and
  wait for visible results or persisted state.

## Sync compatibility on pull requests

The existing PR source checks use a full Git checkout and a disposable
PostgreSQL service. The test reads the three highest stable `vMAJOR.MINOR.PATCH`
tags merged into the PR base commit. A version bump in the PR cannot select an
unreleased build. When a new stable tag enters the base history, the window
moves on the next PR check.

| Client | Server |
| --- | --- |
| Working tree | Working tree |
| Latest stable release | Working tree |
| Previous stable release | Working tree |
| Third most recent stable release | Working tree |
| Working tree | Latest stable release |

Each release is resolved once and extracted to a temporary directory. Each
case gets its own migrated schema. Tests use the selected client modules,
transactional push implementation, and snapshot pagination. Incremental pull
responses come from the fixture transport and the real database log.
The staging suite exercises HTTP and authentication separately. Release tags
represent source versions and are independent of API retirement decisions.

For a local run, use a disposable PostgreSQL database where the test user can
create schemas. With `CATALOG_TEST_DATABASE_URL` set in the environment, run

```bash
node --test tests/compatibility-releases.test.mjs tests/sync-compatibility.test.mjs
```

Local discovery defaults to `HEAD`. Set `NOVEL_COMPATIBILITY_BASE` to the
base commit to reproduce the PR selection. Fetch full history and tags first
if necessary. Without a database, ordinary local unit runs skip the database
cases. The PR job fails if the database or required Git history is missing.
The compatibility run uses no production access or usage data.

## Test layout

- `tests/e2e/library-flow.spec.js`, `tests/e2e/library-live-refresh.spec.js` — load
  the real packaged `dist/` extension via `tests/e2e/fixtures/extension.js`
  (a Playwright persistent Chromium context with `--load-extension`). Local
  data only; don't require the stack.
- `tests/e2e/sync-flow.spec.js`, `tests/e2e/merge-conflict.spec.js`,
  `tests/e2e/account-deletion.spec.js` — also load the real extension **and**
  require the local stack from step 1; they drive Keycloak's own login form
  for the seeded test user (`chrome.identity.launchWebAuthFlow` opens it as a
  real browser tab, which Playwright can interact with).
- `tests/server-sync-api.test.mjs` — a plain `npm test` suite (no Playwright)
  that exercises `server/index.js` over HTTP: acknowledgements, per-item
  rejections, batch limits, and the shape of the canonical state blob. It
  skips in the unit-only run when the stack is absent. `npm run
  test:integration` makes that prerequisite fatal; `make staging-test` and CI
  always use the fatal form, so a green integration gate cannot hide a skip.

  It authenticates headlessly with the OAuth password grant, which is why
  `infra/keycloak-realm.e2e.json` sets `directAccessGrantsEnabled: true`.
  That is the **local throwaway realm only** — `infra/keycloak-realm.json`
  (production) keeps the grant disabled, and the extension itself never uses
  it, only authorization-code PKCE.

## How popup tests use browser tabs

Playwright has no API to simulate a real click on the browser's toolbar icon
(the actual MV3 action-popup surface), so opening `popup.html` as a normal
tab is the only way to drive it — but that makes the popup tab itself the
browser's "active tab," which would break the extension's own
`chrome.tabs.query({active:true})` lookup for "what page was the reader
looking at." `tests/e2e/fixtures/extension.js`'s `stubActiveTab()` installs a
narrow override for that query, pointed at the real chapter tab. The popup
Continue test also opens the URL passed to `chrome.tabs.create` through
`window.open` so Playwright intercepts the first request before it reaches a
live site. Storage, script injection, site parsers and messaging to the
background service worker all run in the packaged extension.

## Requirements

- Docker with Compose v2 (`docker compose ...`) for the sign-in/sync specs.
- Chromium for Playwright: `npx playwright install chromium`, once, if it
  hasn't been downloaded before.
- Node 22.13.x, matching `.nvmrc` and CI.
- Firefox and Safari: Playwright cannot load unpacked WebExtensions in
  either browser, so there's no automated equivalent of this suite for them.
  Firefox has `web-ext lint` (Firefox-specific validation) wired into CI
  instead; Safari relies on the manual checklist in
  [development.md](development.md) plus an Xcode compile check in CI.
