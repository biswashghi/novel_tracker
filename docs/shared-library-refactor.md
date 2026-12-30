# Shared library refactoring specification

## Goal and compatibility boundary

Share library decisions across Chrome, Edge, Firefox, Safari, the iOS, iPadOS and macOS app, Apple widgets and the Kindle web library. Keep each website's logic in its adapter. Keep browser storage, the native bridge, HTTP, authentication and rendering at their respective edges. The baseline includes the existing Kindle implementation.

The shared representation is transient. No new stored fields, migration, change to merge identity, v1 requests or responses, cookie or bearer authorization, site permissions, client headers, ledger contents, account behavior, history retention, sync clocks or backup format. Keep existing modules' public exports usable. Leave versioning to the shipping PR.

## Responsibilities and moves

| Destination | Origin | Contract |
| --- | --- | --- |
| `src/lib/library-fields.js` | `storage.js` normalization and field diff, status menus, native snapshot and Kindle form checks | Status vocabulary, default and followed statuses, bookmark bounds, URL policies, note/tag/rating limits and normalization, creation defaults and patch selection. Preserve existing public exports. Dates come from the caller. |
| `src/lib/library-query.js` | `options.js` currentFilter/render and `server/kindle/library.js` browse | Accept grouped works and filters. Filter, then use existing sort comparators, then optionally paginate. Return original records in a new array. No DOM, storage or SQL. |
| `src/lib/library-view.js` | options refresh, popup recent list, continue-reading, Kindle browse/details | Delegate grouping and resume selection to existing helpers. Prepare chapter indicators from supplied metadata. Support explicit eligibility, exclusions and limits. Keep history scope and pagination at the call boundary. Avoid regrouping during keystrokes. |
| `src/lib/library-edits.js` | storage update and Kindle form planning | Validate target, generation, bookmark head, aliases and patch fields. Distinguish correcting a label from recording a manual read. Return mutation intent without allocating a clock or writing to disk. |
| `src/lib/new-chapters.js` | existing chapter calculations | Reuse source selection, ordinal ordering, history and group aggregation. Keep fetch, demand, retries and notifications out of library rendering. |
| `server/chapter-catalog.js` | Kindle cache SQL | Read valid existing snapshots only for enabled sources. No INSERT, UPDATE, scheduler demand, external lookup or subscription on view. |
| `server/sync-push.js` | duplicate lock and state load in Kindle save | Share the locked mutation writer. Acquire the advisory lock once, check account deletion, read the row FOR UPDATE once and guard stale forms before applying changes. A missing library must stay absent after a failed edit. Preserve receipts, mappings, rejection semantics and sequence. |

The extension keeps storage queues, offline recovery, history compaction and sync scheduling in storage modules. The popup keeps active tab handling. Options retains card reuse, draft preservation, history expansion, settings, trash and stats. The native app continues loading options through LibraryHost. Widget payloads retain their schema. Kindle handlers own session checks, form and query parsing, escaping, bounded pagination and transaction lifetime. No layout redesign is required.

## Site adapters

`src/sites/index.js` is the only registry. Each `src/sites/<id>/site.js` owns hosts, identity, chapter numbering and policy. `parser.js` runs only on matching reader pages. Optional `chapters.js` defines public discovery and ordering. Reuse `identity.js`, `helpers.js`, `defaults.js`, `work-identity.js`, `novel-matching.js`, `linked-novels.js`, `chapter-ordinal.js` and `library-sort.js`. No per-platform site lists or parser copies. Never regenerate identity pins to make this refactor pass.

For each registry entry load `tests/sites/<id>/reader.js`. Exercise matching, saved chapter and work-page fallback, identifier and anchor handling, linked works and resume. For sources with a `source.js` fixture compare ordering and counts from the same data. Sites without a source and unsupported URLs must keep manual bookmarks and initiate no discovery. Keep the parser, site progress, policy and identity suites as separate checks.

## Observable differences to preserve

| Surface | Existing behavior |
| --- | --- |
| Extension and Apple library | Search title, site, individual tags or notes. Status, tag and query must match the same group member. Show the primary record's history. All eight sort modes remain available. |
| Kindle | Search title, site, serialized tags or chapter label. Filter status on the primary, default missing status to reading. Five results per page and ten combined history events per page. Bound the query to 100 characters. Only the existing five sorts are exposed. |
| Popup | Exclude the current group, completed and dropped books. Keep the popup URL guard and limit. |
| Widget | The app supplies up to four active works. Swift can promote a newer Safari or share-menu save before the next sync. A linked ID updates its existing work. An unknown ID appears temporarily as the last tracked item. Widget size still limits display to one, three or four items. Keep the 300-character text limit, 2048-character URL limit and existing badge format. |
| Browser edits | A correction on the same URL can use a label override. A move records a checkpoint. A stale head blocks bookmark edits. Preserve generation checks, validation messages, retry handling and field-only changes. |
| Kindle edits | Explicit manual submissions record a checkpoint even on the same URL. Reject credential-bearing links and retain the existing URL and label bounds. Reject a changed library ID or sequence, including an unrelated change. Keep the primary status and selected-source bookmark targets. |

Unifying the search fields, linked status semantics, history scope, URL canonicalization, same-URL correction and concurrency policy is separate behavior work. Do not silently change those cases to satisfy a parity assertion.

## Order of work and acceptance

1. Freeze the working sources, synthetic inputs and clock. Capture the original UI and expected outputs before extraction. Record existing failures separately.
2. Add independent characterization, cross-surface and site tests first. Test both common results and known differences. Expected IDs, labels, badges, links and mutation payloads must come from reviewed fixtures or baseline captures.
3. Extract fields, query and pagination. Verify empty/unknown filters, Unicode, whitespace, missing values, stable ties, linked chains, cycles, unknown sites, invalid pages and deleted works.
4. Extract view preparation and selection. Keep selected source, work grouping, root tie breaking, navigation fallback, recent ordering, widget exclusions, unknown counts and history order stable.
5. Delegate cache reads and chapter indicators. Verify enabled, disabled, stale, invalid and absent data. Compare per-site results with identical metadata.
6. Extract edit decisions and reuse server locking. Verify no-op, notes, ratings, tags, status, corrections, moves, invalid links, circular aliases, tombstones, restore, rejected retries, unknown fields, clock progression, rollback and two simultaneous submissions.
7. Exercise the real packaged library, local device pairing and sync against disposable infrastructure. Check extension-to-Kindle and Kindle-to-extension edits, sign-out, wrong-account writes and stored history. Run native and package checks independently.
8. Remove duplicate paths, inspect protected files and rerun all gates. Compare UI frames at the same viewport and state. Separate browser-engine and emulator evidence from physical-device evidence.

## Validation and rollout

- Run `npm run verify:quick`, `npm run api:compatibility` and `npm run verify:full`. Use `make staging-test` for disposable sync and browser tests, `make package-test` for the archive, `make platform-test` on macOS and `make deployment-test`. Supply `CATALOG_TEST_DATABASE_URL` for database cases. Report skipped tests separately.
- Measure initial load, search, sort, clearing, history and expansion with `LIBRARY_BENCH=<size> npm run test:e2e -- tests/e2e/library-performance.spec.js`. Use 10, 100, 1,000, 5,000 and 20,000 where resources allow. Record any capacity limits. Compare repeated medians on the same machine and investigate regressions above 10%. Check server query counts, response size, memory and external requests separately.
- Capture desktop, mobile, popup and Kindle shelf, search, details and history. Use synthetic accounts and local fixture storage. Never include real credentials or private libraries. Verify actual Kindle QR pairing, sleep, navigation and bookmark round trip on hardware before claiming device validation.
- No new public paths, domains, services, ports, workflows, proxies, VPS directories or store identities. Keep the existing API image, Keycloak device client and `/kindle` route. API deployment remains manual after main CI. Store clients continue on their normal release cadence. No deployment or publishing is part of this change.

## Definition of done

- Platform entry points delegate shared field, filtering, grouping, recent-selection, chapter and edit decisions.
- Preserve site detection, saved URLs, adapters and identity pins. The four confirmed Kindle exclusions change only the two reader buttons.
- Presentation, capabilities, authentication and persistence remain local to each platform.
- Existing and new tests cover reads, writes, conflicts, public metadata, UI state and compatibility.
- Record browser and native checks, timing limits and any unverified hardware separately.
- Preserve API contracts, stored data, manifests and deployment topology. Document any intentional difference.

## Cleanup decisions

- The popup, filter and editor populate their status options from the same vocabulary. The filter keeps its extra “All” option. The popup and chapter checks exclude completed and dropped works. The app's widget snapshot also excludes paused works.
- Browser corrections and explicit manual reads have separate planners in `library-edits.js`. Both describe changes without allocating a clock. The storage adapter handles offline edits. Kindle supplies the event ID and checks the target, library and sequence inside its transaction. The shared HTTP parser lets browser saves apply site-specific anchor rules while Kindle keeps fragments and rejects embedded credentials.
- The JavaScript widget and last-tracked reports share limits and URL checks with each other. Kindle uses the same numeric bounds but rejects overlong input instead of clipping it. The Swift bridge validates incoming values independently and the share menu reuses its text limit. The separate share queue measures its URL limit in UTF-8 bytes. No snapshot keys changed.
- A conditional save during the account-deletion exclusion window returns the existing stale-form response (409). The sync writer still rejects attempts to recreate a deleted account. Kindle searches trim whitespace before applying the 100-character limit, preserving a space at the cut.

## Apple and Kindle regression checks

- Safari storage can share references between empty lists. Pending work owns its array, and the reader removes duplicate raw pending entries from the rejected list while retaining real rejections.
- A concurrent first sync and library read adopt a single Keychain session. A real account switch still invalidates the old sync.
- Check both Kindle buttons against the actual saved host. The browser and native widget retain the original URL even when the Paperwhite cannot use it. See [reader compatibility](kindle.md#reader-compatibility) for first-registration checks.

## Earlier cleanup verification

These results describe the local refactor before the Apple and Kindle fixes. The PR checks cover the combined changes.

The new tests reproduced both regressions before the fixes. A signed-in Kindle save after deletion returned 503, and a search cut at a space returned one extra title. Both now match the original. The stale-form mock returns database row counts and checks the library ID and sequence independently. It also requires one advisory lock, one state-row lock, a rollback and no writes.

All 40 reader cases check saved links, anchor normalization and linked status and bookmark targets. Work-page fallback is exercised where the site has an index. All 20 public-source fixtures have an expected count of one and check the next and latest chapter across the full library and Kindle, plus the widget badge. The packaged browser checks the status options in the filter, popup and editor. Swift checks cover the pre-sync overlay and the native input limits.

Forty fresh screenshot pairs matched the original RGB pixels across Chrome, Edge, the popup, desktop and mobile WebKit, app layouts and the JavaScript-disabled Kindle preview. All four widget payloads matched. These checks use local fixtures. The gallery below records the initial refactor comparison, including Firefox and the Apple simulators.

The final `npm run verify:full` exited successfully. The coverage stage passed 729 tests with 91.47% line coverage and skipped its staging prerequisite. The subsequent staging run passed all 17 API checks and 70 browser cases. The three opt-in benchmarks ran separately. All 17 packaged Chromium cases passed. Chrome and Firefox package validation, Firefox lint, the Swift library checks and both unsigned Xcode builds passed. An earlier Chromium launch crashed before the Webnovel test started. Two isolated retries and the fresh full run passed unchanged.

The 117 protected checksums, per-site tree, deployment scripts and generated manifests matched the initial working copy. No release version, API version, site registration or deployment setting changed in this cleanup.

### API-first rollout

The updated server works with the tagged `v1.7.0` client. A local Chromium build from tag `b6c4d3e` using the test endpoints passed `library-sync-parity.spec.js` against the new API image and a disposable realm. It exercised both directions of sync, a stale save, deletion, restore and history with JavaScript disabled on the Kindle side. This test used the tagged source, not an installed store binary.

Keep the current store version for the API rollout. Include the shared source, server dependencies and lockfile in the API build. The existing manual deployment provisions the Kindle device client. No store release is required to enable the Kindle web library. Ship the browser and native changes in a subsequent versioned release. See [Kindle checks](kindle.md#deployment-and-checks) and [release procedures](release.md).

### Performance follow-up

All three opt-in Chromium checks passed at 100 books. The popup made one library read per sample. The first seven paired samples at 1,000 books showed median browser task time rising from 442 to 492 ms. A second isolated run reversed the starting order and used 15 alternating samples per build. Median task time was 364 to 367 ms at 1,000 books and 41.7 to 41.9 ms at 100 books. The larger difference did not repeat. At 1,000 books the second run measured warm reload at 624 to 610 ms, sort at 127 to 131 ms, search at 16.9 to 16.8 ms and clear at 131 to 132 ms.

The initial 5,000-book migration and render took 19.96 seconds in the original and 18.87 seconds after cleanup. Both exceed the normal 15-second assertion. The diagnostic allowed 60 seconds without changing the test suite. At 20,000 books the in-memory Kindle comparison again produced identical HTML. That case did not exercise a browser with 20,000 cards.

## Initial refactor validation

The baseline was the local working copy immediately before the extraction. It already included Kindle, the site registry changes and deployment work. No release or deployment was performed.

| Check | Evidence |
| --- | --- |
| Baseline behavior | The frozen original passes all 64 cases from `library-parity.test.mjs` and `site-library-parity.test.mjs` with the disposable database. The packaged browser characterization also passed on the baseline. |
| After extraction | The final `verify:quick` run with PostgreSQL and the staging API available passed 743 tests with no skips. Line coverage was 92.97%. |
| Site adapters | 40 registry-driven reader checks and 20 chapter source checks. The disabled-source case caught an extra empty badge field during extraction. It is now absent as before. A database check covers missing, fresh, stale, gone and invalid snapshots and verifies no changes to catalog rows. |
| Cross-platform sync | The isolated staging run passed 17 API tests and 70 browser tests. Three opt-in performance tests were skipped in that suite. The real extension and the JavaScript-disabled Kindle client exchanged status and bookmark changes, rejected a stale form and preserved history through deletion and restore. |
| Packaging and deployment | 17 packaged Chromium checks passed. Chrome and Firefox archive validation passed. Firefox lint reported zero errors and warnings. The original and refactored Chrome, Firefox and Safari manifests were byte-identical. API compatibility, Compose validation and deployment orchestration checks passed. All 117 saved checksums across sites, identity pins, workflows, Compose and proxy configuration matched. Deployment scripts were compared separately. |
| Visual review | The local gallery at `build/library-refactor/gallery/index.html` contains 112 original PNGs and 14 paired GIFs. It uses the local store screenshot fixtures. The archive is `build/library-refactor/library-parity.zip`. These are local review outputs excluded from release packages and source control. |

51 of 56 screenshot pairs matched pixel for pixel. Edge history differed in 41 pixels near the bottom of the frame. In the four iPad simulator shots Safari displayed an additional tab strip on the second run. This shifted the shelf and search results by 92 screenshot pixels and changed the visible area of the history and editor. The fixed-size iPad WebKit comparisons matched exactly. The gallery retains the unmodified simulator images.

Chrome, Edge and Firefox rendered packaged assets with synthetic storage. Safari previews used WebKit, plus Mobile Safari on iPhone and iPad simulators. The app previews used WebKit with the native bridge simulated. The large widget used a SwiftUI preview with system link wrappers omitted. Kindle used the actual server views at 636 × 740 in WebKit with JavaScript disabled. No physical Paperwhite or Apple device was tested. The GIFs sequence captured states and do not measure device speed.

### Native and performance checks

The native library test and Xcode builds for macOS and the iOS simulator completed successfully. The full verification log ends with both Xcode successes. The local zsh wrapper failed after npm finished because it used a read-only variable for the exit code. The individual gates and the independent final quick run were checked separately.

The table shows median elapsed milliseconds over seven alternating Chromium runs per build with identical synthetic inputs. Columns show original → refactored. The machine was also running verification jobs, so these figures are a capacity check. They do not establish a speedup.

| Books | Warm reload | Sort | Search | Clear | History | Edit |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 222.5 → 227.0 | 1.9 → 1.5 | 0.4 → 0.4 | 2.3 → 2.4 | 0.5 → 0.7 | 1.8 → 1.8 |
| 100 | 211.0 → 199.1 | 14.1 → 13.2 | 2.0 → 2.1 | 14.3 → 14.4 | 6.3 → 6.4 | 2.7 → 2.6 |
| 1,000 | 1849.2 → 1159.4 | 168.5 → 161.3 | 22.3 → 20.2 | 159.3 → 150.1 | 46.1 → 37.8 | 12.2 → 12.4 |

Both packaged builds exceeded the existing 15-second assertion for 5,000 books with ten history events each. A separate 60-second diagnostic loaded all 5,000 cards in 34.56 seconds before and 20.55 seconds after, including migration. The repository timeout is unchanged. No 20,000-card browser run was attempted. At 1,000 books, median browser task time went from 536 to 635 ms despite shorter visible interaction times. Isolated performance validation remains open.

For a separate server check, both builds rendered identical shelf HTML for 10, 100, 1,000, 5,000 and 20,000 single-checkpoint records with search, title sorting and pagination. The 20,000-record result was 6,846 bytes and the paired process peaked at about 160 MiB. This measures in-memory browsing and template rendering only. No network or database time is included.
