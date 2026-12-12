# Technical roadmap (post-1.2.0)

Written 2026-12-12 from a review of `main` at `d6f5075`. `plan.md` covers the
remediation round and the quick wins, and nearly all of it has shipped: single
writer, poison-pill rejections, bounded `appliedMutations`, trash/undo, dark
mode, shortcut and context menu, CSV export, heatmap, Continue reading, sorts,
live refresh, and the iOS app's status screen. This document is the next layer
down: features that need real design work and change the data model, the
protocol, or the platform boundary.

## Where the codebase stands

**Strong already**

- The domain is genuinely platform-neutral. `sync-core.js` is plain data in and
  plain data out, and the server runs the same merge code as the clients.
  Several items below depend on that.
- HLC clocks, field-level LWW, remove-wins tombstones and generation guards are
  sound, and they are tested with replay, idempotence and two-device e2e specs.
- The release machinery is unusually mature for a project this size: one
  version for four stores, a PR build matrix, an API-version registry with a
  retirement gate, live parser checks every night, and drilled backups.

**Ceilings the next features will hit**

| # | Ceiling | Where | Why it matters |
|---|---|---|---|
| C1 | `chapterHistory` is uncapped on the client and the server | `sync-core.js` (`MAX_APPLIED_MUTATIONS` comment), `storage.js` | `chrome.storage.local` gives about 10 MB without `unlimitedStorage`, and every write reads and writes the whole blob. A heavy reader reaches the cap in a few years, and each write gets slower until then. |
| C2 | `sync_mutations` is never compacted | `server/index.js` pull handler | A new device pulls from cursor 0 and replays every mutation the account has ever made. Cost grows with account age, not library size. |
| C3 | Unknown fields are dropped | `FIELD_NAMES` / `normalizedFieldPayload` in `sync-core.js` | Any new synced field is erased by an older client or server on the round trip. This blocks almost every feature below. |
| C4 | A chapter is an opaque URL plus a label | `ChapterEvent` | There is no chapter number, so no "N chapters behind", no progress percentage, no gap detection, and no way to compare positions across sites. |
| C5 | Parsers are compiled code shipped in the bundle | `src/lib/site-parsers/*` | A site redesign means a release to four stores, one of them behind Apple review. The nightly layout check finds the breakage but cannot ship the fix. |
| C6 | The server matches novels on plaintext URLs | `findCanonicalNovelId` → `matchesNovelIdentity` | Rules out end-to-end encryption until identity matching works on blinded keys. |
| C7 | Sync is a 15-minute poll | `background.js` alarm | Fine for bookmarks, not good enough for "I just read a chapter on my phone". |

## Roadmap

Ordered by dependency first, then value. Every protocol-visible change follows
AGENTS.md: additive within v1 where that is truly additive, a new major version
otherwise, and old handlers stay in place.

### Phase A: foundations (unblocks everything else)

#### A1. Forward-compatible sync schema (fixes C3): done

Shipped on `sync-unknown-fields`. The rules are in
[sync-api.md](sync-api.md#schema-evolution). In short:

- Unknown field names and chapter-event keys are kept, clocked and merged on
  every replica (the server too, since it runs `sync-core.js`), but never
  materialized.
- A pulled mutation of an unknown type advances the clock and is otherwise a
  no-op. Before this it could create a blank novel.
- The server rejects a mutation that would give a novel more than 64 field
  names (`too-many-fields`).
- Backup import and the legacy migration still take known fields only.

Two changes from the original sketch:

- **No `schemaFeatures` flag.** Once every replica keeps what it doesn't
  understand, no peer needs to know what another understands. The
  `api_client_usage` ledger already shows when old clients are gone, which is
  the only "can I rely on this" question left.
- **The server still rejects unknown mutation types.** Accepting them would
  leave its canonical state blob without their effect, and a later server that
  understood the type would have to rebuild the blob from the log. New types
  ship server first instead.

The roll-out claim was checked: clients up to 1.2.0 patch with known fields
only and never erase unknown registers, so nothing waits on old clients
updating.

#### A2. Chapter ordinals (fixes C4): done

Shipped on `chapter-ordinals`. `parseChapterOrdinal(label, url)` in
`src/lib/chapter-ordinal.js` returns `{ volume?, chapter, part? }` or null, and
each materialized novel carries `lastReadOrdinal`.

- **Derived, not stored.** Nothing new is synced, existing history gets
  ordinals retroactively, and a better rule improves every past read without a
  migration. A parser that knows more than its label (AO3's chapter `<select>`)
  can later store one on the event, which A1 already preserves.
- **The label wins over the URL.** A URL number counts only after a "chapter"
  word, because bare path numbers are site ids (Royal Road, AO3, Chikari).
- **Parsers unchanged.** Every supported site's label or URL already has the
  number. Patreon titles like "DoF 1.6" stay null rather than being guessed.
- **Only the head is parsed.** Parsing every history entry made materializing
  about 45% slower (50k chapters: 30 ms to 44 ms). History callers call the
  parser themselves.
- **Excluded from `libraryChecksum`**, pinned by a test, so upgrading doesn't
  make remembered accounts re-upload.
- Arabic digits only in 第N章-style labels. Chinese numerals wait until a
  supported site needs them.

**Next consumers** (each a small PR): natural sort by ordinal, a "skipped N
chapters" hint on auto-progress jumps, and "N behind" once B1 lands.

#### A3. History floors and log compaction (fixes C1 and C2)

Three PRs: the floor, server truncation, and per-novel client storage.

**1. History floor: done.** The rules are in
[sync-api.md](sync-api.md#history-floor). Changes from the sketch:

- **The floor carries a count**, `{ at, count }`, because the library sort,
  the CSV export and the library card all count history entries as chapters
  read. Materialized novels gain `earlierChapterCount`, only when nonzero, so
  libraries without a floor keep their checksum.
- **Keep the newest 500, and anything from the last 400 days.** A count-only
  cap would cut into the 26-week heatmap and streaks for fast readers; the
  time window means a novel still holds every read the stats look at.
- **Raised in batches of 100**, so the floor costs one patch per hundred old
  reads rather than one per read.
- **The server rejects a floor at or above the newest read**
  (`invalid-history-floor`), so a bad client can't empty a novel's history.
  A re-link sends the floor after the novel's reads for the same reason.

**2. Server truncation: done.** The canonical `sync_states` blob is already a
snapshot at `sequence`, so there is no `sync_snapshots` table:

- Nightly, `sync_mutations` rows and receipts older than 30 days are deleted
  and `log_floor_sequence` records the cut. Replay without receipts is still
  safe (see `MAX_APPLIED_MUTATIONS`).
- A pull below the cut gets the blob rewritten as ordinary mutations, in pages
  of whole novels (`server/snapshot-pull.js`). Every client already applies
  those, so **v1 stays as it is and no v2 is needed**, and a cold pull costs
  O(library), not O(account age).
- Clients sort a pulled page by clock, so ordering is carried by clocks alone:
  generation catch-up uses origin clocks, and a tombstone's delete uses its
  own `deletedAt`, exactly as the log would have replayed.

**3. Client storage split: done.** `novel-tracker:library` holds the sync
state without its novels, plus `novelIds`; each novel has a
`novel-tracker:novel:<id>` key. A save writes the index and only the novels
whose JSON changed since the background last read or wrote them, in one `set`.
Changes from the sketch:

- **The old key goes at once.** The new layout is written in one `set` and
  read back from the same state, so there's nothing to keep the old blob for
  until the next sync. Libraries from before sync still migrate through the
  same path.
- **The materialized `novel-tracker:novels` copy is no longer written.** It
  doubled every write and nothing read it except the pre-sync migration. The
  library page re-reads on any change to the index or a novel key.

### Phase B: headline reader features

#### B1. New-chapter detection (backlog item 1, needs A2)

**First cut: done** for Royal Road (per-fiction RSS), AO3 (`/works/<id>/navigate`)
and Wattpad (`/api/v3/stories/<id>?fields=parts(...)`): all three serve every
chapter's id, so "N new" is exact when the bookmark is in the list, falling
back to A2's ordinals and then to dates (Royal Road's feed holds ten posts).
None needs a DOM, so no offscreen document yet, and no new permission: every
supported site already has a host permission. A pass every 30 minutes checks
at most 12 novels, 4 per site, each at most every 6 hours, with
`If-None-Match`/`If-Modified-Since`, a doubling backoff on 403/429/5xx, and no
cookies. The library page asks for a pass when it opens (Safari on iOS). An
on/off toggle sits in the top bar; off also deletes what was fetched. The toolbar
badge counts novels with new chapters, and notifications are opt-in through
`optional_permissions` (asked for when switched on, so updating the extension
prompts no one; Safari has no notifications API and its build drops the
permission). Still to do: the other sites (HTML, so an offscreen document on
Chrome) and B3's remote kill switch.

Wuxiaworld followed: its novel page embeds the newest chapter as JSON (slug,
number, publish time), so it is counted by chapter number. Checked the rest
(2026-12): NovelBin, ScribbleHub and Creative Novels answer a cookieless
request with a bot challenge (503/403/522), Chikari renders its chapter list
client-side, and Light Novel Translations' feed carries only comments. Those
need either the reader's own cookies (`credentials: "include"`, a privacy
trade-off worth its own decision) or a rendered page, so they wait.

The original sketch:

- Each parser gets an optional `latest(homeUrl) → { ordinal, url, label,
  publishedAt }` that prefers a feed or JSON endpoint over HTML. Royal Road
  publishes a per-fiction RSS feed. Check what the other sites offer before
  committing to HTML.
- Runs from the existing alarm, at most N novels per tick, with jitter, a
  per-host token bucket, `ETag`/`If-Modified-Since`, exponential backoff on
  429/403, and a global kill switch (see B3, which can switch it off remotely).
- HTML parsing in an MV3 service worker has no `DOMParser`. Use an offscreen
  document on Chrome; Firefox's event page has the DOM. On Safari iOS
  background work is unreliable, so run it when the app or popup opens instead.
- **UI:** an "N new" badge, a "New chapters" library filter, and optional
  notifications (needs the `notifications` permission; make it opt-in).
- **Data:** `latestKnown` is per-device cache, not synced; only "last read"
  syncs. That avoids clock fights between devices that poll at different times.

#### B2. Mid-chapter position (needs A1): done

A `readingPosition` field on the novel, `{ url, paragraph, hash, fraction }`,
synced as an ordinary LWW field (A1 keeps it on older replicas). Changes from
the sketch:

- **A novel field, not a key on the head event.** Events are immutable and
  dedupe by id, so updating one in place would need a new mutation type; a
  field already merges by LWW, and the position only counts while its `url`
  is the novel's current chapter.
- **Saved when the page is hidden or left**, and on single-page chapter
  changes, not on a timer: one synced change per sitting. Moves under 1% are
  dropped.
- **Restored only from the top of the page** with no `#anchor`, so a reader
  who already scrolled or followed a link keeps their place; a small note
  offers "Start of chapter". The paragraph is found by its text hash first,
  so inserted ads or notes don't shift it, then by index, then by fraction.

The original sketch:

- The content script records where the reader is on `pagehide` and
  `visibilitychange`: a paragraph index plus a short hash of that paragraph's
  text, so it survives ads shifting the layout, with a scroll fraction as the
  fallback.
- Restored on reopening from the popup, Continue reading, or the library.
  Scroll to the paragraph whose hash matches, else the nearest index, else
  the fraction.
- Stored as a `position` key on the head `ChapterEvent`. That needs A1, and
  positions must not mint a history event per scroll: update in place with a
  clock, LWW, debounced to about 30 seconds.
- Also gives "finished vs. opened" for free (position past 90%), which B4 uses.

#### B3. Declarative, signed parser rules (fixes C5)

**Engine and first sites: done.** `NovelTrackerParserCore.registerRuleSet`
interprets a rule set: hostnames, a path rule (an `anchor` segment or a
`start` prefix, a `min` length, named `captures` counted from the anchor or,
when negative, from the end), and per field an ordered list of sources —
`text` (selectors), `slug`, `path` (a template over captures), `og`, `src`,
`link`, `titlePart` and `stripSiteSuffix` — the first non-empty wins, with
`useful` dropping placeholder text. Rules are data: no regex or code comes
from a rule, an unknown source kind or a bad selector reads nothing instead of
throwing, and a template naming a missing capture gives nothing rather than
the site root. Royal Road, NovelBin, Creative Novels and Light Novels
Translations are rule sets now, with the same output on every parser test.

**Remote delivery waits on two decisions:** who holds the Ed25519 signing key
(a deployment secret, generated outside this repo), and the store-policy
review (Chrome Web Store, AMO and App Store each allow data-only remote
configuration under conditions that go in the listing notes). Once those are
settled, the server serves signed JSON, the client verifies it against the
compiled-in public key, and the bundled rule sets stay the offline floor.

Found while checking: Light Novels Translations now puts the novel's title in
the chapter heading ("Ambition of Oda Nobuna — Volume 5 Chapter 6 Part 3"),
so its nightly layout check fails on `main` too. A rule-set fix once remote
rules exist; a parser fix until then.

The original sketch:

- Turn the simple parsers (most of them: selectors plus URL-segment rules)
  into JSON rule sets interpreted by a fixed engine in `parser-core.js`. Keep
  code parsers for the hard cases (Webnovel, AO3, Patreon).
- The API serves `/v1/parser-rules` (or v2) as JSON signed with Ed25519. The
  public key is compiled into the extension, and the bundled rules are the
  floor and the offline default. Rules are data, never code: no `eval`, and
  regexes run with a length cap and a time budget. Read the AMO,
  Chrome Web Store and App Store policies on remote configuration before
  starting. Data-only configuration is generally allowed but must be stated in
  each listing's review notes.
- Wire it to the nightly `site-layouts` job. A failing site opens an issue
  with the captured DOM, the fix is a rules PR, and merging it publishes the
  new rules with no store release.
- **Long tail:** many smaller translation sites run on a handful of WordPress
  reading themes. A theme-family rule set detected from DOM signatures would
  add dozens of sites per rule set.

#### B4. Smarter auto-progress (needs B2)

**Mode: done.** "Count a chapter once I've read most of it" (Settings menu,
off by default) holds auto-progress until the reader has scrolled through 85%
of the chapter, or, on a page too short to scroll, spent 15 seconds on it in
view. It needs the scroll signal, not B2's stored position, so it does not
wait on B2. Manual saves are unaffected.

**Reading time: done.** The content script counts seconds a page is in view
with activity in the last minute and reports them on hide, on leave, and each
minute; the background keeps them per local day (400 days) and per novel (with
the last 50 chapters timed, for a pace), on this device only. The stats bar
shows reading time this week, and the "N new" pill adds "about 1 h 20 min" once
a novel has a pace from three chapters.

The original sketch:

- Today a chapter counts as read when it loads. Add an optional "count a
  chapter once I've read most of it" mode built on B2's position signal and
  active reading time (visible, plus scroll or keyboard activity within the
  last N seconds).
- Local-only reading-time stats extend `reading-stats.js` with minutes per
  day, chapters per hour, and a finish estimate ("about 6 hours left"
  combines B1's total, A2's ordinal and measured pace).

#### B5. Multi-source novels and better import

**Linking: done.** `aliasOf` is a synced LWW field. A linked novel shows on
its root's card under "Also on", with its own chapter and an Unlink; chains
resolve to the root, and a loop or a link to a novel no longer in the library
counts as no link, so deleting or unlinking just brings the card back. The
edit form's "Same novel as" sets it, and storage refuses a link that would
loop. Each source keeps its own history, auto-progress and new-chapter checks;
merging histories by ordinal and offering links automatically are left until
readers ask. **Import adapters: not built.** Neither Goodreads nor
NovelUpdates exports chapter URLs, and an entry without one can't be tracked
or opened, so they would add titles and little else.

The original sketch:

- **Work aliasing:** link two library entries (the same novel on NovelBin and
  on Webnovel) as sources of one work. Model it as an LWW
  `aliasOf: canonicalNovelId` field, with the UI showing one card and the
  history merged by A2's ordinals. Unlinking clears the field, so nothing is
  lost.
- Offer the link automatically when titles match fuzzily and the ordinals are
  close.
- **Import adapters:** NovelUpdates reading-list export and Goodreads CSV,
  through one `ImportAdapter` interface that produces the same draft records
  as JSON import, with a dry-run preview showing matches and conflicts.

### Phase C: platform depth

#### C1. Native library on iOS and macOS, plus widgets

- The Safari app currently shows only the last tracked chapter, passed over
  native messaging. A native SwiftUI library would let the app sync on its own:
  it already holds the Keychain session.
- **Don't fork the merge rules into Swift.** Run the existing `sync-core.js`
  bundle in JavaScriptCore behind a small Swift facade. One implementation of
  HLC and LWW across all clients is the property worth protecting.
- **Then:** a WidgetKit "Continue reading" widget, App Intents ("Open my next
  chapter" in Shortcuts and Siri), and Handoff from Mac Safari to iPhone.
- Needs an App Group container for the widget's snapshot.

#### C2. Faster sync propagation (fixes C7)

- **Cheap step:** while the library or popup is open, poll every 30 seconds;
  sync on the browser's `idle`→`active` change; and have the server return
  `retryAfter` and `hasRemoteChanges` hints.
- **Real step:** Web Push to the extension service worker, a silent "pull now"
  with no content. Chrome supports push in extension service workers. Check
  Firefox and Safari support first, and spike before committing.
- Server side: `push_subscriptions(subject, device_id, endpoint, keys)`. Send a
  push after each successful push batch from another device, coalesced.

#### C3. End-to-end encrypted sync (needs A1 and A3, fixes C6)

`plan.md` deferred this as conflicting with server-side merging. That is only
half true: LWW compares clocks, mutation ids and sequences, never values, so
values can be ciphertext. The real blockers are:

1. **Identity matching** reads URLs (`findCanonicalNovelId`). Replace it with
   a blinded `identityKey = HMAC(userKey, canonicalNovelKey)` sent alongside
   the encrypted payload, and match on equal keys. A server-assisted fuzzy
   match is lost; it moves client-side.
2. **Key management:** a passphrase-derived key (Argon2id), or a key wrapped by
   the Keychain on Apple platforms and synced through a recovery code. Losing
   the key means losing the cloud copy, which needs an honest UX.
3. **Migration:** a per-account opt-in that re-encrypts by pushing fresh
   mutations, then asks the server to truncate the plaintext log (A3's
   machinery).

Ship as v2 or v3 with a per-account capability flag. Unencrypted accounts keep
today's path.

### Phase D: server, only when the numbers call for it

- Move the rate limiter from a per-process `Map` to Postgres or a gateway, but
  only before running a second container.
- OpenTelemetry traces on push and pull, with replay time as a metric (the
  20-second O(n²) regression in `plan.md` 1.9 would have shown up there first).
- Partition `sync_mutations` by subject hash, but only if A3's truncation turns
  out not to be enough.

## Suggested order

```
A1 ──► A2 ──► B1 ──► B5
 │      └───► B4 ◄── B2
 ├──► A3 ──► C3
 └──► B2
B3 (independent; start any time)
C1 (after A3: wants snapshots)    C2 (independent)
```

1. ~~**A1**~~ done.
2. ~~**A2**~~ done. **B3** can start any time, since A2 left the parsers
   alone.
3. **B1**, the most-requested reader feature, now possible.
4. ~~**A3**~~ done: floor, truncation, and per-novel storage.
5. **B2 → B4**, then **B5**.
6. **C1, C2, C3** by demand.

## Measure first

Before committing to A3's timing, add two anonymous, aggregate numbers to the
existing `api_client_usage` ledger: a bucketed state size and a bucketed
mutation count per subject. Never per-account values, per the AGENTS.md rule
against account data in that ledger. Whether C1 and C2 are months or years away
decides whether A3 is next or fourth.

## Per-feature checklist

Each item ships the way this repo already ships:

- One PR per chunk, with before and after media in `docs/pr-media/`.
- API changes registered in `docs/api-versions.json` and passing
  `npm run api:compatibility`.
- Unit and e2e coverage, keeping the coverage thresholds.
- Privacy policy updated for anything that adds data (B2 positions, B4 reading
  time, C2 push endpoints, B3 rules fetch).
- New permissions (`notifications`, `offscreen`) justified in each store
  listing's notes.
