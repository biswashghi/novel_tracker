# API contract

Installed apps call two public APIs on the same host. Each has its own major
version, so one can move to v2 while the other stays on v1.

| API | Served by | Current routes |
| --- | --- | --- |
| Sync | `server/` | `/v1/...` |
| [Sign-in](#sign-in-api) | `deploy/better-auth/` | `/better-auth/authorize`, `/better-auth/extension/...` |

[Versioning](#version-and-client-identity) and the
[lifecycle rules](#api-lifecycle-rules) apply to both.

## Sync API

Every endpoint accepts a Keycloak bearer for the `novel-tracker-api` audience.
Requests and responses are JSON. The optional [Better Auth pilot](../deploy/better-auth/README.md)
also accepts signed access tokens for the API origin from the one registered
extension client. The API rechecks the subject, provider binding, account status
and deletion marker. In the sync-only configuration, that issuer can use only
the sync routes. The interactive owner configuration also accepts that same
client on the existing catalog and account routes. No v1 request body changes.

For a Better Auth verifier dependency failure before the handler runs, the API
returns `503` with `x-novel-tracker-retry-auth: legacy`. A client retaining its
original Keycloak login can retry once. A generic server error or lost response
cannot trigger immediate replay. Keep pending mutations and use the normal
receipt protocol on the next pass.

## Version and client identity

The major version is part of every public route: `/v1/...` for sync and
`/better-auth/v2/...` onwards for sign-in. Sign-in v1 shipped in 1.8.2 without
a version in its paths. Those paths are v1 permanently. Never reuse them for
another version.

A change is compatible only when every published client keeps working without
changing what it sends or expects.

| Allowed within a version | Needs a new major version |
| --- | --- |
| New route | Removing, renaming or moving a route |
| New optional request field | New required field, or stricter validation of an existing one |
| New response field | Removing or renaming a field, or changing its type or meaning |
| | Changing a status or `error` value that clients act on |
| | Changing the token claims listed under [Sign-in API](#sign-in-api) |

Servers serve every version in `src/lib/api-version.js`, not only the current
one. Only clients choose a version. ESLint blocks server code from importing
the client's current-version routes.

Clients send these headers on every request, except when a browser opens
`/better-auth/authorize`:

- `X-Novel-Tracker-API-Version: <major version of the API being called>`
- `X-Novel-Tracker-Client-Version: <manifest/app version>`
- `X-Novel-Tracker-Client-Platform: chrome|firefox|safari|safari-ios-app`

The URL is authoritative. On the sync API a conflicting version header is
rejected with `400`; the header may be absent for older installed clients, and
responses carry `X-Novel-Tracker-API-Version: 1`. The sign-in API requires all
three headers and answers a missing or conflicting version with
`403 {"error":"unavailable"}`, which never signs a reader out.

The sync server stores only the API version, client version, platform, first/last
seen timestamps, and aggregate request count in `api_client_usage`. It does not
store an account or device identifier there. This durable aggregate is the
retirement signal; ordinary container logs can rotate.

## `POST /v1/chapters/lookup`

Authenticated, opt-in lookup of public chapter metadata. The request contains
only `{"works":[{"site":"royalroad","id":"21220"}]}`. Send 1–12 entries with
public ID strings. The request body limit is 8192 bytes. Unknown sources,
invalid IDs and additional fields return 400. Supported sites disabled on
this deployment return no hits. No client-provided URL is fetched.

The response is `{"results":[]}` for a miss. Each hit contains `site`, `id`,
`ageMs`, up to 5000 ordered chapter `keys` and the last 20 or fewer `recent`
entries with `key`, `url`, `label` and `publishedAt` (empty when unknown).
Match by site and ID, never response position. By default results are less
than six hours old. Clients requesting `?adaptive=1` also receive `lifetimeMs`.
A successful check remains valid until its next scheduled refresh, capped
at seven days. After a failed refresh the maximum age is six hours. Clients
discard results when `ageMs >= lifetimeMs` and use six hours when the server
omits the field. A lookup renews demand for enabled books and never waits on an
external site. The client evaluates unread status locally and can retrieve
missing results directly. See [operations and retention](chapter-catalog.md).

## `POST /v1/sync/mutations`

Accepts `{ "mutations": NovelMutation[] }`. The server deduplicates each
mutation by `(subject, mutationId)`, applies the remove-wins/HLC rules, and
returns:

```json
{
  "acknowledgedMutationIds": ["uuid"],
  "rejectedMutations": [
    { "index": 0, "mutationId": "uuid", "reason": "invalid-mutation" }
  ],
  "novelIdMappings": [
    { "localNovelId": "uuid", "canonicalNovelId": "uuid" }
  ],
  "state": { "version": 1, "novels": {} },
  "mutations": [],
  "cursor": "opaque-cursor"
}
```

### Limits

At most 500 mutations per batch (`413` beyond that) and 8 KB of JSON per
mutation. The body limit is derived from the two so a worst-case *legal* batch
can never be refused by an opaque body-size error before per-item validation
runs. Clients push in slices of at most 500 (`MAX_PUSH_BATCH` in
`src/lib/sync-client.js`): linking a device to a different account can queue
its whole library, which can exceed one batch.

### Re-linking an account

A device remembers, per account it has synced with, that account's cursor and
a checksum of the library at the end of the last sync (`syncAccounts` in the
local state). Switching back to an account whose checksum still matches queues
nothing and resumes from that cursor. Otherwise the queued snapshot uses
mutation ids derived from the account, novel, and content
(`link:<subject>:<novelId>:<hash>`), so receipts acknowledge the unchanged
parts instead of re-applying them. Group fields by their original edit clock
and send each group separately. The initial create includes the identity
fields needed for matching. A recent read must not re-date a note or rating.

### Rejections

A structurally invalid or oversized mutation is reported in
`rejectedMutations`, never silently skipped. This matters because a client
drops a pending mutation only when it hears back about it: a silently skipped
mutation would sit in the pending queue and be re-sent on every future sync,
wedging that account permanently.

`index` is the mutation's position in the submitted array and is the field
clients should match on — the one mutation an id cannot identify is the one
rejected for having no usable id. Current reasons are `invalid-mutation`,
`payload-too-large`, `too-many-fields` (see schema evolution below),
`invalid-history-floor` (see history floor below) and `too-many-novels` (a
mutation that would add a novel to an account already holding
`MAX_NOVELS_PER_ACCOUNT`, 20,000, tombstones included). Clients treat every
reason alike, so a new one needs no protocol version.

### Novel identity

The server picks a pushed novel's canonical id with `matchesNovelIdentity`,
which uses the site rules in `src/sites/` it was deployed with, and records the
choice per device. Changing a site's identity rules therefore changes merges
for every installed client. `tests/identity-pins.test.mjs` pins the current
decisions; regenerate it only for an intended change.

### Schema evolution

Clients and the server keep data they do not understand, so a field added by a
newer client survives a round trip through older replicas:

- **Fields.** Every payload key of a `novel.create`, `novel.patch` or
  `novel.restore` except `event` is a field. A field name this version does not
  know is stored as an LWW register with its clock, merged like any other, and
  returned in the canonical `state`. It is never materialized, so it does not
  reach the library UI, exports, or the re-link checksum. Names must match
  `^[a-z][A-Za-z0-9]{0,39}$` and must not be an inherited `Object` member or a
  structural name (`id`, `event`, `chapterHistory`, `lifecycle`, `generation`,
  …); other names are ignored on every replica.
- **Chapter events.** Extra keys on `payload.event` that follow the same naming
  rule are kept on the stored event. `id`, `url`, `label`, `source` and `readAt`
  are always this version's own, and `readAt` remains the mutation clock.
- **Mutation types.** A client that pulls a type it does not know records it as
  applied, advances its clock, and otherwise ignores it. It never creates a
  novel for it. The server still rejects unknown types with `invalid-mutation`,
  so the server must be deployed before any client that sends a new type.
- **Field cap.** The server rejects, with `too-many-fields`, a mutation that
  would give one novel more than `MAX_FIELDS_PER_NOVEL` (64) distinct field
  names, known fields included. The check lives on the server because the
  server's order is the one every replica sees.
- **Authoring boundary.** Backup import and the legacy-array migration author
  new mutations from untyped JSON and take known fields only
  (`pickKnownFields`). Preservation is for data a newer client already synced,
  not for arbitrary keys in a file.

Clients up to 1.2.0 drop unknown fields when they apply pulled mutations, but
they never erase them elsewhere: their patches carry only known fields, and
LWW leaves registers a mutation does not mention untouched. They also keep any
unknown field that arrives in an adopted canonical `state` (and include it in
their JSON export, which newer versions' import ignores).

A new synced field therefore needs no protocol version. Ship the server first,
then the client that writes the field, and add the name to `FIELD_NAMES` in the
version that should display it.

### Local recovery and ordering

The client measures each complete mutation as UTF-8 JSON before batching.
Oversize and rejected changes are retained locally for review and retry.
A rejected create holds its dependent reads. Correcting and saving that
book retries those changes, except for operations from a stale generation.
Deleted books do not show an error. Undo brings back any pending correction.
An edit made during upload waits for the next pass. Missing receipts for the
submitted batch and a reset during confirmation still require a retry.

JSON backups include optional `unsyncedChanges`. A local recovery copy survives
an account switch or editing a restored book. Import keeps copies for later,
and can explicitly recover notes, ratings, tags, status and reads on matching
backup rows. It never executes a saved delete or restore.

A new checkpoint without a book receives
`missing-novel`. On an active book, v1 maps creates, field edits and reads to
the canonical generation. This includes clients that restored a book offline.
An outdated delete or duplicate restore gets a receipt and canonical state
without advancing the log or changing the book.
The `chapterLabelOverride` field carries an event ID and a replacement label
so a correction does not create another read.

Apply log pages in server sequence order. Field clocks still determine which
value wins within a generation. A delayed edit can have an earlier clock
than the restore that made it valid.

### History floor

Chapter history is capped per novel by a replicated floor, the `historyFloor`
field: `{ at: <clock>, count: <integer> }`.

- **Eviction.** Every replica drops the novel's chapter events whose `readAt`
  is at or below `at`, and ignores any later checkpoint at or below it. That is
  what keeps replay idempotent once an event id is gone.
- **Merge.** The floor is a max-register, not LWW: the higher `at` wins (then
  the higher `count`) whatever the clocks, because a replica that has evicted
  reads cannot take them back for a lower floor.
- **Authoring.** A client raises the floor after recording a read, once at
  least `HISTORY_EVICT_BATCH` (100) of the novel's reads are both outside its
  newest `HISTORY_KEEP_COUNT` (500) and older than `HISTORY_KEEP_MS` (400
  days). `count` adds the reads it collapses to the previous count, and the
  library shows `count` plus the remaining history as chapters read.
- **Validation.** The server rejects, with `invalid-history-floor`, a malformed
  floor or one at or above the novel's newest read. A re-link therefore sends
  the floor after the novel's reads.

Clients up to 1.2.0 ignore the field and keep their own history, but adopt the
server's capped history with the canonical `state`, so their chapters-read
count can drop to the remaining history.

### `state` and `appliedMutations`

`state` is the full canonical blob and is **omitted** when a batch applied no
changes (a duplicate replay or an all-rejected batch) except when
returning the winning book after an obsolete lifecycle operation, so steady-state polling
stays small. Clients must still adopt `novelIdMappings` from a response that
carries no `state`, but not its `cursor`: that is the account's latest
sequence, which can include other devices' changes the response doesn't carry,
so the client pulls them instead. After a response that does carry `state`, the
client needs no further pull.

The blob never contains `appliedMutations`. `sync_mutation_receipts` is the
server's durable dedup record, so keeping the map in the JSONB state only made
`sync_states` grow without bound and get rewritten on every batch. Clients keep
their own bounded replay map (`MAX_APPLIED_MUTATIONS`) and must restore it when
adopting a canonical blob.

Replaying an already-applied mutation is safe without that map: checkpoint
events dedupe by event id or fall at or below the history floor, field patches
lose LWW to newer clocks, and delete/restore are generation-guarded.

## `GET /v1/sync?cursor=opaque-cursor`

Returns up to 1,000 mutations visible after the cursor plus the next cursor and
`hasMore`. A missing
cursor performs the initial account pull. The server returns tombstones as
ordinary `novel.delete` mutations so clients suppress stale updates.

The log is not kept forever. Each night the server deletes `sync_mutations`
rows and receipts older than 30 days and records the highest deleted sequence
as the account's `log_floor_sequence`. A pull whose cursor is below it,
including a missing cursor, is answered from the canonical `state` instead,
rewritten as ordinary mutations in pages of whole novels:

- one `novel.patch` per group of field registers that share a clock, at that
  clock and with the register's `serverSequence`;
- one `checkpoint.record` per kept chapter event, at its `readAt`;
- for a novel past generation 1, a `novel.delete` and `novel.restore` for each
  earlier generation at origin clocks, so a device holding an older generation
  catches up;
- a `novel.delete` at `deletedAt` for a tombstone.

Snapshot pages include `snapshot: true`. Updated clients replace the local
projection only after reading every page, then replay pending local work.
Both log and snapshot responses can carry `libraryId`, the server state ID.
After a change of ID, restart at the initial cursor and repopulate from the
device. An ordinary empty page at the same cursor leaves local records alone.

Their ids start with `snapshot:`, the intermediate cursors with `snapshot:`
too, and the last page returns the sequence the state was read at, so the
client continues with the log. Mutations that also appear in the log after
that point replay idempotently. Clients already apply all of this, so it needs
no new API version, but a cold pull no longer returns the original mutations.

## `DELETE /v1/account/data`

Erases everything synced to the account — states, mutations, receipts, id
mappings, and purge records — while leaving the account itself intact. The next
sync repopulates the server from whatever the device still holds. This is what
the endpoint below used to do, and it is the reset the integration suite uses
between runs.

## `DELETE /v1/account`

Before deleting the identity, the server places a one-day deletion marker
under the same lock that serializes pushes. The data changes and marker commit
when the identity provider confirms deletion. The admin requests share a
ten-second timeout. Failure rolls back the database changes and releases
waiting pushes. After success a late push receives HTTP 409.
The marker contains a subject digest and expiry, separate from API usage.
The data-only reset does not place a marker.

Deletes the account itself. Required by App Store guideline 5.1.1(v), which
does not accept deactivating or disconnecting as a substitute.

Steps run in this order, chosen for their failure modes:

1. For Apple, revoke the provider grant before deleting any identity. The
   primary Keycloak path reads the stored token from `broker/apple/token`.
   For an approved Better Auth bearer, the API signs a purpose-specific request
   for the issuer to revoke its encrypted Apple grant. Neither issuer receives
   the other issuer's bearer. An Apple `invalid_grant` counts as revoked.
2. Stage library deletion, the immediate deny marker and, on a configured
   deployment, the issuer cleanup job in the same subject transaction.
3. Delete the Keycloak identity through the admin API and commit. A failed
   identity request rolls the library and the pending cleanup job back.
4. The worker delivers an idempotent, signed cleanup request. The issuer removes
   the subject, provider links, sessions, grants and stored Apple credential.
   A delivery outage leaves a durable retry. A data-only reset skips this job.

Unavailable admin or provider prerequisites stop the deletion before commit.
See the [transition plan](keycloak-transition.md) for removing the remaining
Keycloak dependencies.

## Sign-in API

`deploy/better-auth/handoff.mjs` serves these routes and `login.mjs` serves
`authorize`. Every `POST` is form-encoded, at most 8192 bytes, and includes
`client_id=novel-tracker-owner`.

| v1 route | Request fields | Success |
| --- | --- | --- |
| `POST /better-auth/extension/login-start` | `provider`, `redirect_uri`, `state`, `code_challenge`, `hint` | `{"request"}`, or `{"available":false}` to use Keycloak |
| `GET /better-auth/authorize` | `request`, and `redirect_uri` on Firefox | Redirects to the provider, then to `redirect_uri` with `state` and either `code` or `error` (`cancelled`, `use_keycloak`) |
| `POST /better-auth/extension/login` | `code`, `code_verifier` | Tokens and `email` |
| `POST /better-auth/extension/exchange` | `ticket`, `code_verifier` | Tokens |
| `POST /better-auth/extension/refresh` | `refresh_token` | Tokens. The refresh token always changes |
| `POST /better-auth/extension/end` | `refresh_token` | `{"ok":true}` |

Tokens are `provider`, `access_token`, `refresh_token` and `expires_in`.
Clients read `iss`, `aud`, `sub`, `sid`, `client_id` and `exp` from the access
token, so those claims are part of v1.

| Failure | Meaning | Client |
| --- | --- | --- |
| `403 {"error":"invalid_grant"}`, on `refresh` only | The login has ended | Clears that login |
| `403 {"error":"unavailable"}` | Request refused | Keeps the login |
| `503 {"error":"unavailable"}` | Temporary fault | Keeps the login and retries later |

Never return `invalid_grant` for any other reason, including an unsupported
version.

The API server also calls `identity`, `kindle`, `revoke-apple` and `retire`
under `/better-auth/extension/` with signed tickets. They deploy with the API
and no installed app calls them, so they are not part of this contract. They
are listed as `internalActions` in `deploy/better-auth/versions.mjs`.

## Lifecycle rules

The API must retain accepted mutations for idempotency, retain delete
tombstones for 30 days, and prevent non-restore mutations from reviving a
deleted book or an old delete from removing a restored book. The server must use the same `sync-core` merge rules as
the extension; it must not replace a complete novel document.

## API lifecycle rules

`docs/api-versions.json` is the machine-checked lifecycle registry. Sync
versions are under `versions`, sign-in versions under `auth`. An existing
major-version route contract is append-only until that version is retired.
Normal evolution is:

1. Add the new major version alongside the old one and mark the old version
   `supported`. Do not change the old handlers' behavior.
2. Release clients that use the new version across Chrome, Firefox, Safari
   macOS, and Safari iOS.
3. Keep the old version **supported, not deprecated**, while any known client
   still calls it. Store approval and automatic updates can take weeks.
4. Once every known installed copy has upgraded or been removed, observe seven
   continuous days with no old-version request. Recheck all four distribution
   channels, record the installation confirmations and ledger window under
   `docs/api-retirements/`, and retire the old code in one owner-approved PR.

There is no idle `deprecated` phase or compatibility fallback after retirement.
For this small user base, direct confirmation from every known installation is
required; aggregate traffic alone cannot prove that a dormant copy is gone.

The sign-in service does not record usage yet, so there is no evidence that a
sign-in version is unused. The gate refuses to retire one until it does.

What enforces this:

| Check | Catches |
| --- | --- |
| `npm run api:compatibility` | Code, the Swift app and the registry disagree |
| The same check in PR CI, against `main` | Deleted version records, removed routes, a skipped `supported` phase, or missing retirement evidence |
| `npm run contract --prefix deploy/better-auth`, in PR CI | The real sign-in service lacks a registered route, or refuses a supported version |
| Startup of both servers | A registered route without a handler. The sign-in service also refuses an undeclared one |

The checks compare routes and versions, not fields. Review request and response
changes against the table in [versioning](#version-and-client-identity). A
breaking change ships as a new major version, never as an in-place edit to a
route installed apps already use.

## Identity-provider setup

After the Keycloak container is available at the configured auth domain, add
Google under **Identity providers** in the `novel-tracker` realm.
Keep their client secrets in Keycloak's database/admin UI rather than in this
repository or the Docker Compose environment.

Apple is brokered the same way, as a generic OIDC provider with the alias
`apple`, so both sign-in buttons share one PKCE flow that differs only by
`kc_idp_hint` (see `AUTH_PROVIDERS` in `src/lib/config.js`). Because it is a
plain web OAuth flow, it works in Chrome and Firefox too, not only on Apple
platforms. `scripts/configure-keycloak.sh` creates it. Two details are not
optional:

- The authorization URL must carry `?response_mode=form_post`. Apple rejects
  the request otherwise whenever `name` or `email` is in scope, and Keycloak's
  generic OIDC provider has no field for the response mode.
- `storeToken` and `addReadTokenRoleOnCreate` must be on, or account deletion
  cannot read the Apple refresh token it has to revoke.

Apple's client secret is an ES256 JWT that expires within six months rather
than a fixed string (`server/apple-client-secret.js`). When it lapses, every
Apple sign-in fails in a way that reads like a Keycloak fault, so
`scripts/rotate-apple-secret.mjs` refreshes it on a timer.

Google and Apple are deliberately **separate accounts**, even for one person
with one email address, so each keeps its own synced library. The realm sets
`duplicateEmailsAllowed` with `loginWithEmailAllowed` off to stop Keycloak's
"account already exists" screen from interrupting the flow in an extension
popup — safe here because readers only ever authenticate through a provider.

The extension uses Authorization Code with PKCE. `novel-tracker-extension`
must have an audience mapper that adds `novel-tracker-api` to access tokens.
`scripts/configure-keycloak.sh` makes that mapper idempotently on deployment.
