# Shared chapter discovery

## Decisions and sequence

1. Protect bookmarks first. Carry forward the Royal Road ordering regression in #93. Exercise the packaged extension on synthetic chapter A, chapter B and index pages for all registry entries. Check one record, history, and no index overwrite. Treat a blocked live page as unknown. Independently check chapter sources since a working reader does not imply a usable index.
2. Share source definitions. Each site's module converts a known novel into a public ID and validates that ID before constructing a fixed HTTPS feed URL. Never let the client supply the fetch URL. Keep comparison, history, badges and notifications on the device. Reject empty, malformed or off-site results and retain the last good snapshot. Investigate public sources for the ten remaining sites and only enable confirmed ones.
3. Add an authenticated v1 batch lookup. Reuse existing authentication, request limits, platform transport and usage headers. Accept up to 12 site/ID pairs. No full browsing URLs, cookies, reading positions or history in the request. Use one PostgreSQL row per public work and a short renewable demand window. Avoid storing subscriber lists. A request can still reveal reading interests to the service. Avoid logging IDs and bodies.
4. Run a bounded worker in the API process. Use database coordination across replicas, one outbound request at a time, a per-site cooldown, exponential backoff, a timeout and a response size limit. Schedule from observed publication activity. Stop checking expired demand and purge it. Bound the queue. Track site-level success, parse errors, throttling, age and backlog without titles or IDs.
5. Add an explicit device preference, off by default, for signed-in readers. Fetch a batch before direct checks. Fall back on cache misses, stale data, unavailable service, sign-out or unsupported sites. Preserve direct check limits and local-only behavior. Never announce the first observation. Server refresh does not imply push delivery while the app is closed.
6. Test schema migration, deduplication, expiry, concurrent workers, failure isolation, validation, fresh versus stale results, settings, and compatibility with older servers. Run the existing build, lint, compatibility and test gates. Verify each enabled source from the deployment network before rollout. Ship server first, then clients. Disabling the worker and lookups must restore direct checks without a client downgrade.

## Additional readers (December 14, 2026)

Eight additional sources use the existing direct and shared checks. Each
check requests one public resource per work. The backend defaults to a
six-hour minimum interval and 90 seconds between requests per new site.

- Re:Library and The Wandering Inn use the series index and web edition
  table of contents, respectively.
- SpaceBattles and Sufficient Velocity use main-story threadmarks. Open a
  threadmark link with a `#post-…` fragment to track the selected post.
  Ordinary replies and thread pages without a selected post are ignored.
- Tapas uses the series RSS feed for novels. A bookmark outside the feed
  window can leave the unread count unknown.
- Konkon requires a complete single-page list and skips locked or unpublished
  chapters. Kakuyomu requires the full public episode count.
- Syosetu uses one [public API](https://dev.syosetu.com/man/api/) request
  for the episode count of a serial and maps positions to numbered reader
  links. Counts above 5,000 are unsupported.

## WEBTOON (December 16, 2026)

WEBTOON uses one request per series to the mobile site's public episode
list, which answers by series number alone for originals and Canvas series.
The list pages and RSS feeds need the genre and title in the path and
redirect otherwise. Canvas series have no feed. Episodes whose free release
is still in the future (Fast Pass) are skipped. A list that reports more
pages is rejected rather than read as complete. Canvas IDs carry a
`canvas-` prefix.

Honeyfeed and FanFiction.net support reading progress only. Public requests
encountered access challenges. Neither site schedules discovery requests.

## Follow-up issues and acceptance criteria

- P0. Review the nightly warnings for sources with no successful sample for a week. Distinguish access failures from layout changes before editing parsers.
- P1. Reduce wasted checks on long-paused books. Measure demand expiry, queue lag, direct fallback rate and conditional-response hit rate before changing intervals. Avoid telemetry containing work IDs.
- P1. Improve unread accuracy for limited feeds, volume resets, deleted parts, translations and paid previews. Show an unknown count when ordering is ambiguous. Never guess sequential URLs.
- P1. Offer per-book mute and show when each source was last verified. Distinguish unavailable, delayed, unsupported and up to date.
- P2. Test continuous readers and delayed hydration on mobile and desktop. Link editions only on explicit confirmation. Explore on-page discovery for sources that require a session.
- P2. Consider push delivery only after measuring demand. It requires separate authorization, retention and unsubscribe handling.

## Pilot and rollback

The service is disabled by default. Deploy the additive schema and API before
enabling clients. Verify a source with the API's actual network egress. From
a checkout on that network, run the following probe for a single site.

```sh
npm run test:e2e:live -- tests/e2e/live/chapter-sources.spec.js --grep 'Royal Road'
```

Enable verified site IDs through the API environment variable
`CHAPTER_CATALOG_SITES` (comma-separated, for example `royalroad,wattpad`).
Recreate the API container after changing it. Check the hourly
`Chapter catalog health` log for backlog, oldest overdue interval and last
success. The single worker holds one database connection during a bounded
request. At a five-second tick a replica can start at most 720 checks per hour
before latency or site cooldowns. Watch backlog before increasing capacity.
The first lookup queues work and the device uses direct checks until a fresh
result exists. Confirm a second client sees a hit for the same public work.
Verify that disabling shared checks stops future lookups on that device.

Remove any site returning repeated challenges, wrong-work links or unreliable
ordering. Empty the variable and recreate the API service to disable the
entire pilot. This preserves ordinary sync and direct checks. Keep the route
and migration for previously installed clients.

### Operating limits

- The default capacity is 5,000 distinct works, with no subscription records.
  Set `CHAPTER_CATALOG_CAPACITY` to a positive integer to change it. Invalid
  limits and site IDs without a public source fail startup. A lower limit
  stops new admissions until the catalog falls below capacity.
  Eight days without a lookup ends demand. Cleanup runs hourly.
- One worker tick every five seconds per API replica. A database advisory
  lock permits one active outbound fetch across the deployment. A site waits
  at least 30 seconds between successful fetches. Responses are limited to
  2 MiB and 25 seconds, with no cookies or redirects. Per-site policies
  can increase the minimum interval and spacing. See the [adapter
  guide](../src/sites/README.md) and the generated nightly site report.
- Check recent work hourly if the last two releases were less than 12 hours
  apart, or every three hours for other releases within two days. Otherwise
  check every six hours. After 30 and 90 days without a dated release, check
  daily and weekly respectively. Undated indexes stay on six hours.
- A failed request or unreadable layout retains the previous result. Retry
  after 15 minutes, doubling up to a day. A missing work waits a day without
  penalizing unrelated books. A malformed page delays just that work.
  Network failures and throttling delay the site. Adaptive lookups accept
  successful snapshots until their scheduled refresh, up to seven days.
  Failed refreshes and older clients retain the six-hour freshness limit.
  Clients revisit the catalog at least every six hours while active.
- The extension still needs to run to update badges and deliver notifications.
  Signing out or opting out stops new requests. It does not delete a shared
  public entry used by other readers. Database backups follow the existing
  deployment retention schedule.

## Additional public chapter lists

FreeWebNovel.net and NovelFull use their recent releases boxes. NovelFull
lists up to six chapters. Its public book page worked in Chromium but
blocked headless requests, so verify access before enabling shared checks.
Peaches at Dusk uses the newest page of APV and RWP posts.
These lists arrive newest first. Jadefish
Translation and Chrysanthemum Garden expose chapter links in reading order.
Chrysanthemum Garden can include unavailable listings, so only links marked
as having text qualify. All five use the six-hour policy and 90-second site
spacing. See the [site matrix](site-support.md) for reader and cover limits.

## Evidence and remaining sources

Local public probes on December 13, 2026 used no account credentials. The six
source tests cover one public work per site. Deployment network access remains
unverified. ReadNovelFull and Light Novels Translations exposed a labeled
latest link on two different books apiece. Neither guarantees the complete
list. Bookmarks crossing a volume or advancing within a part can show an
update without a numeric count.

| Other site | Observed limitation | Next useful check |
|---|---|---|
| NovelBin | Catalog request returned 503 | Recheck the public index from deployment egress |
| ScribbleHub | Series page returned 403 | Look for a public series feed |
| NovelFire | Book page returned 403 | Verify a public table of contents if accessible |
| Webnovel | Book index returned a challenge | Compare public mobile and desktop catalogs |
| Creative Novels | Public request timed out | Confirm a stable series URL and retry |
| Chikari | Reader works in Chromium, raw response lacked chapter links | Test on-page detection after hydration |
| Patreon | Creator posts do not establish a single series | Require explicit series identity and public visibility |
| Shin Translations | Series sample contained mixed volume groups and partial lists | Verify a complete ordered index across both URL styles |

### Repeatable verification

- `npm run build && npm run test:e2e -- tests/e2e/site-progress.spec.js`
  exercises all registry entries with locally routed synthetic pages.
- Set `CATALOG_TEST_DATABASE_URL` to a disposable PostgreSQL database for
  `node --test tests/chapter-catalog.test.mjs`. The test creates and drops a
  dedicated schema. PR validation supplies an isolated service.
- `make staging-test` exercises authentication and browser integration.
- The nightly workflow reports reader layouts and source probes separately.
  It carries forward the last successful date and missed runs in a 30-day
  artifact. A workflow warning flags seven days without success, or seven
  missed runs when no previous success is known.

### December 14 local verification

All eight new public sources passed one live sample each. Eight new reader
samples passed in Chromium. Honeyfeed and SpaceBattles returned access
challenges on direct browser navigation. The public SpaceBattles HTML
also passed a separate Chromium check with page scripts disabled. Honeyfeed
remains unverified. Its adapter skips ambiguous book links.

### December 13 local verification

The final live run verified 27 of 36 reader pages. Two Patreon samples were
locked previews. The tests confirmed that these previews do not advance
bookmarks and skipped them for reader verification. NovelBin (two),
ScribbleHub (one), Creative Novels (one) and NovelFire (three) were
unverified. Five chapter sources passed. AO3 passed an earlier run but
was unavailable in the last combined check and on a separate retry.

The synthetic browser suite reproduced index overwrites on Royal Road,
Wuxiaworld, NovelBin, Light Novels Translations and Chikari. All 14 flows
passed after the fixes. Staging passed 14 authenticated API tests and 40
Chromium tests, including the signed-in opt-in flow. The isolated database
test separately exercised a cache hit through the API and extension checker,
concurrent workers, stale results and backoff. Neither staging nor a local
network probe verifies a production VPS.
