# Kindle web library

## On a Paperwhite

1. Sync your books from Novel Tracker on your phone or computer.
2. Connect the Kindle to Wi-Fi. In the browser, open `https://api.novel.bghimire.com/kindle`. Bookmark this address.
3. On a personal device, optionally check **Remember this Kindle**. Tap **Sign in with phone**. Scan the QR code on your own Kindle, or enter the displayed code at the address shown. Use the same sign-in provider as your other device. Check the account and code on your phone against the Kindle before tapping **Approve Kindle**.
4. Tap **Open my library** on the Kindle. If approval is still pending, wait a few seconds and tap again.

Without the checkbox your session lasts up to eight hours and ends on an API restart. A remembered sign-in survives restarts. Opening the library, saving an edit or loading a chapter renews it for 30 days, up to 90 days from pairing. Offline page turns never renew it. Pairing codes last at most ten minutes in either mode.

Use **Sign out** for this device. To revoke a lost Kindle, sign in to the same account in another browser and use **Sign out here and on all remembered Kindles** at the bottom of the library. Revocation stops future access. Close any open chapter before sharing a device.

Use **Search** to apply the text, status and sort controls together. Each page shows up to five books. **Refresh** checks for changes from your other devices. **Read** opens a supported text chapter in the Kindle layout. **Visit site ↗** takes you to the saved page on the source site. Tap a title for the full chapter name, recent history, linked sources, notes and edit controls.

Save both the chapter name and its URL to move a bookmark. Status changes apply to the primary book. Bookmark edits apply to the source listed beside the saved chapter. If another device synced a change while the form was open, reload and check your place before editing again.

This is an online library. It does not download books, install an extension or track reading on external pages. Some reading sites require JavaScript or a separate sign-in. New chapter counts appear only for enabled sources with recent public data already in the shared catalog. An absent count does not mean the book is up to date.

## Reader compatibility

The API derives the same compatibility matrix for everyone from the [site registry](../src/sites/index.js). Each `src/sites/<id>/site.js` declares the text reader and original browser capabilities separately. Changes take effect with an API deployment. There are no per-account overrides or compatibility database rows.

| Site support | Built-in reader | Original site | Shelf and book details |
| --- | --- | --- | --- |
| Full | Yes | Yes | **Read** and **Visit site ↗** |
| Reader only | Yes | No | **Read** |
| Browser only | No | Yes | **Visit site ↗** |
| Unsupported | No | No | Unavailable on Kindle |

This follows the saved URL, including edited links and linked books. Only eligible chapter URLs can use the reader. If the reader service is disabled, only the browser option applies. Saved URLs, history, status and bookmark editing stay available in every state. Invalid links show **Link unavailable**.

On a push to main that changes site adapters, the live site workflow compares the previous and current `SITES` registries. Each new ID gets one `npm run scan:kindle -- <site-id>` run and its own HTML and JSON artifact. Editing or reordering existing sites, scheduled checks and manual workflow dispatches do not start scans. If a job fails, rerun it from the same push. Completed report artifacts for that run prevent duplicate scans. The runner uses sandboxed Chrome Stable for the browser estimate and an isolated Docker Compose project with the production Lightpanda renderer and restricted proxy for the reader. Each eligible sample gets a separate anonymous reader request. Sites that explicitly exclude extraction report **Not configured**. If the previous registry is unavailable, the comparison fails without scanning all sites.

During an approved API deployment, the VPS compares the candidate registry with the last deployed image. This covers multiple merges in one release. It checks new reader configurations and sites switching **Read** on, using the same public samples and Lightpanda probe from the VPS network. The GitHub browser estimate stays separate. Unchanged readers and sites with `kindleReader: false` receive no requests.

The deployment summary shows how many samples loaded per site. Every sample must produce a readable chapter before a new **Read** option can go live. A blocked, timed-out or mixed result stops that deployment before the running API changes. Sites with `kindleReader: { enabled: false }` can ship with their existing browser setting even if extraction fails. A passing scan never changes the setting automatically.

Run `npm run scan:kindle -- <site-id>` with Docker Compose and Playwright Chromium installed to generate `build/kindle-compatibility/subset.html` and its JSON counterpart. The JSON `result` is the browser estimate and `reader` is the extraction verdict, both per sample and per site. Reader success requires a displayable chapter under the same checks used by the API. A mixture of successful and unsuccessful loads is **Mixed**. Inconclusive results do not prove incompatibility. Reports contain public sample URLs and measurements, never chapter text.

Review the report before changing an adapter. Keep **Visit site ↗** for blocked, timed-out or mixed browser results. Confirm browser failures on the device before setting `kindleCompatible: false`. If the server consistently cannot load the site, keep its reader configuration available for scans with `kindleReader: { enabled: false }`. CI never changes deployed settings.

## Experimental text reader

When enabled, **Read** opens an eligible saved chapter in the library. The Kindle receives the whole chapter in a single HTML document. Once it has loaded, **Prev**, **Next** and the text-size control work without Wi-Fi or JavaScript. CSS shows one section at a time. Long sections can scroll so a larger font or smaller screen never cuts off the end of a paragraph.

The reader tries public text chapters on enabled sites. The site adapter identifies the chapter and selects its reading area. Only the saved chapter is displayed, even when the page contains multiple chapters. A blocked, login-only, unusually short or unrecognized chapter can fail to load. The reader does not sign in to a source site.

Use **Visit site ↗** when the page needs sign-in or the reader cannot extract it. Konkon and BornToBeNovel only offer **Read** because their original pages are incompatible with the Kindle browser. Royal Road, Webnovel and ScribbleHub use **Visit site ↗** because server requests encountered verification pages. WEBTOON uses it for illustrated episodes. Chikari and WTR-LAB show **Unavailable on Kindle**. Public Patreon posts are read individually because adjacent posts can belong to unrelated works.

- Opening a chapter or turning a page leaves the synced bookmark alone. The current page and font size live in the open browser document. This is temporary reading access. Closing the tab, reloading or losing the page during sleep may require reconnecting. Opening the book again from the library loads the saved chapter from the beginning.
- **Next chapter & save** appears on the last page when the source supplies a usable link. It needs a connection and an active session. It loads the destination, checks the work and saves a synchronized chapter bookmark. A failed load or a conflicting bookmark change leaves the library untouched.
- The API opens the public chapter path in a fresh anonymous Lightpanda process. It strips query strings and fragments, except for a validated numeric forum post anchor used locally to select the right post. Source sites see the server request. No Kindle credentials, library details or source cookies are supplied. Browser responses and extracted chapter text never enter the sync database.
- The isolated renderer handles one chapter at a time. The server retains only the latest navigation token and associated bookmark information in the existing Kindle session. Signing out or replacing the chapter invalidates the previous token. A restart clears the next link. With a remembered session you can reopen the chapter from the library without pairing again. Close the reader when sharing a device, since signing out elsewhere cannot erase an already delivered page.

### Where the reader gets its data

![Fastify sends the whole chapter once. The Kindle turns pages locally and sends a separate form to advance the synced bookmark.](kindle-reader-architecture.svg)

| Data | Where it lives | What Kindle uses |
| --- | --- | --- |
| Account library | Browser storage or the Apple app’s SQLite database, synced to PostgreSQL `sync_states.state` | The [library view](../server/kindle/library.js) selects a subset. Cover URLs, tags, ratings and older history can exist even when absent from the shelf. |
| Public chapter index | PostgreSQL `chapter_catalog.snapshot` for supported, recently checked works | [Chapter counts](../server/chapter-catalog.js) use public identifiers. The [snapshot](../src/lib/chapter-catalog.js) has up to 5,000 keys and the 20 most recent entries with links, labels and publication dates. It has no chapter body. |
| Compatibility observations | [Scanner](../scripts/scan-kindle.mjs) report artifacts and a reviewed compatibility flag in the site adapter | The shelf checks the flag. Scans do not supply saved text to the reader. |
| Original page and scripts | Temporary [Lightpanda process](../server/kindle/lightpanda.js) during an online chapter request | The existing site registry, parser files and `readerRoot` locate the text. The browser closes after extraction. |
| Chapter text, including unread pages | The [HTML document](../server/kindle/views.js) in the Kindle browser | Fastify paginates and escapes the text during the request. Each paragraph appears once. The reader retains no chapter text on the server after responding. |
| Page and text size | Fragment link and checkbox in the open document | [CSS](../server/kindle/kindle.css) selects the current section and text size. The size choice accompanies an explicit advance so the next chapter can use it. |
| Remembered sign-in | PostgreSQL `kindle_sessions` | A hash of the opaque cookie, account subject, creation and expiry times. The API discards identity tokens. |
| Next-chapter navigation | [Kindle session](../server/kindle/reader.js) in Fastify memory | When there is a next link, the session holds an opaque token, library, book and record IDs, the work identity, and the current and validated next URLs. No separate chapter cache or page lookup is needed. |
| Saved chapter | The existing [bookmark editor](../server/kindle/library.js) and [sync writer](../server/sync-push.js) update the account state and mutation log | Explicit successful advance records the chapter URL and label with the checkpoint. A later sync brings that change to installed devices. Chapter text and page number stay out of the mutation. |

**Read** submits the book ID and CSRF token to `POST /kindle/read`. Fastify resolves the bookmark from the authenticated account and returns the full document directly with `Cache-Control: private, no-store`. Links such as `#p2` change the visible section in that document. They send no requests to the API or source. The reader does not use persistent browser storage.

**Next chapter & save** submits the opaque token and CSRF token. Fastify resolves the validated next link from the session. It checks the stored bookmark, loads the destination and verifies the work before calling `saveEdit`. The write checks the library identity and sequence inside the transaction. Page turns and failed chapter loads do not create checkpoints.

### Renderer isolation and checks

Production Compose runs the API, renderer and outbound proxy from the same API image. Its [Dockerfile](../server/Dockerfile) copies a digest-pinned Lightpanda 1.0.11 binary. The [renderer](../server/kindle/renderer.js) has no database credentials or route to the internet. Its [proxy](../server/kindle/egress.js) allows HTTPS only to registered public reader hosts. Only the validated URL goes to the renderer. An isolated process controls Lightpanda over loopback, then exits to release the source page, scripts and request buffers. Extraction failure leaves the bookmark untouched. There is no fallback engine.

PR validation and deployment both run a JavaScript and prose extraction check without network access. The renderer repeats it before reporting ready. To check a locally built Linux API image, run

```sh
docker build -f server/Dockerfile -t novel-tracker-api:local .
NOVEL_API_IMAGE=novel-tracker-api:local make check-kindle-renderer
```

Production sets `KINDLE_READER_ENABLED=1` and waits for renderer readiness. The ordinary local library defaults to off. Enable the reader only alongside the two private services in [production Compose](../compose.production.yml).

Run `node --test tests/kindle.test.mjs tests/kindle-reader.test.mjs` for route and policy checks. Set `CATALOG_TEST_DATABASE_URL` to include session expiry, restart, revocation and bookmark transactions. Run `npm run test:e2e -- tests/e2e/kindle-reader.spec.js` to test rendering and JavaScript-free navigation without contacting a novel site.

## Deployment and checks

The API serves HTML at `/kindle`. Pairing in the imported directory uses [Better Auth](../deploy/better-auth/README.md#kindle-pairing). Deploy the issuer before the API. No store build, new domain or change to the versioned sync contract is required. The first deployment replaces old Kindle cookies. Pair again to access the same library.

The [Better Auth lab](../deploy/better-auth/README.md) exercises the HTTPS phone and JavaScript-disabled Kindle flows for an imported account and new Google and Apple identities with signed provider fixtures. It checks that reading leaves the library unchanged and a bookmark syncs to the same library. Run `node --test tests/kindle-pairing.test.mjs` for consent, cancellation and expiry tests. Set `CATALOG_TEST_DATABASE_URL` to include restart and revocation checks.

Production requires HTTPS. The API adds `0006_kindle_sessions.sql` on startup. Every remembered request checks PostgreSQL for expiry and revocation. A daily cleanup removes expired rows. Pairing grants, ordinary sessions and next-chapter links are process-local.

For the legacy Keycloak-only local test stack, follow [the local setup](testing-locally.md) and run
`npm run test:e2e -- tests/e2e/kindle.spec.js`. The test uses two browser contexts, disables JavaScript on the simulated Kindle, and verifies the saved chapter through the sync API. For manual testing, open `http://localhost:8792/kindle`. Use a second browser on the same computer for the verification address with the seeded `e2e-tester` account. The default local stack binds to loopback, so a physical phone or Kindle cannot use those localhost addresses.

For a hardware check after rollout, verify QR scanning, cookie persistence after sleep, returning from an external chapter and a manual bookmark round trip to another device. With the reader enabled, open a long chapter, disable Wi-Fi, change text size, scroll and turn pages in both directions. Reconnect before advancing, then check the synced chapter on a second device.
