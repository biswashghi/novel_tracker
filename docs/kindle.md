# Kindle web library

## On a Paperwhite

1. Sync your books from Novel Tracker on your phone or computer.
2. Connect the Kindle to Wi-Fi. In the browser, open `https://api.novel.bghimire.com/kindle` once the Kindle server update is deployed. Bookmark this address.
3. Tap **Sign in with phone**. Scan the QR code on your own Kindle, or enter the displayed code at the address shown. Use the same sign-in provider as your other device. Approve **Novel Tracker for Kindle**.
4. Tap **Open my library** on the Kindle. If approval is still pending, wait a few seconds and tap again.

Use **Search** to apply the text, status and sort controls together. Each page shows up to five books. **Refresh** checks for changes from your other devices. **Open** takes you to the saved chapter on the original site. Tap a title for the full chapter name, recent history, linked sources, notes and edit controls.

Save both the chapter name and its URL to move a bookmark. Status changes apply to the primary book. Bookmark edits apply to the source listed beside the saved chapter. If another device synced a change while the form was open, reload and check your place before editing again.

This is an online library. It does not download books, install an extension or track reading on external pages. Some reading sites require JavaScript or a separate sign-in. New chapter counts appear only for enabled sources with recent public data already in the shared catalog. An absent count does not mean the book is up to date.

## Reader compatibility

By default, for a confirmed incompatible destination, the shelf and saved-page buttons show **Not compatible**. The saved URL, history, status and bookmark editor stay available. This follows the destination host, including an edited link or a linked book's current source.

On a push to main that changes site adapters, the live site workflow compares the previous and current `SITES` registries. Each new ID gets one `npm run scan:kindle -- <site-id>` run and its own HTML and JSON artifact. Editing or reordering existing sites, scheduled checks and manual workflow dispatches do not start scans. If a job fails, rerun it from the same push. Completed report artifacts for that run prevent duplicate scans. The runner uses sandboxed Chrome Stable. If the previous registry is unavailable, the comparison fails without scanning all sites.

Review the report before changing an adapter. The browser replay estimates support. Blocked, timed-out, mixed and readable samples keep **Open**. Even a likely failure needs confirmation on the device before setting `kindleCompatible: false` in that site's `site.js`. No scan results are written into production. A manual single-site check writes to `build/kindle-compatibility/subset.html`.

## Experimental text reader

When enabled, **Read** opens an eligible saved chapter in the library. The Kindle receives the whole chapter in a single HTML document. Once it has loaded, **Prev**, **Next** and the text-size control work without Wi-Fi or JavaScript. CSS shows one section at a time. Long sections can scroll so a larger font or smaller screen never cuts off the end of a paragraph.

The reader supports public text chapters on Chikari, Konkon, BornToBeNovel and WTR-LAB. Image-only Chikari series still show **Not compatible**. A blocked, login-only, unusually short or unrecognized chapter can fail to load. The reader does not sign in to a source site.

- Opening a chapter or turning a page leaves the synced bookmark alone. The current page and font size live in the open browser document. This is temporary reading access. Closing the tab, reloading or losing the page during sleep may require reconnecting. Opening the book again from the library loads the saved chapter from the beginning.
- **Next chapter & save** appears on the last page when the source supplies a usable link. It needs a connection and an active session. It loads the destination, checks the work and saves a synchronized chapter bookmark. A failed load or a conflicting bookmark change leaves the library untouched. WTR-LAB's button-only navigation is currently unsupported.
- The API opens the public chapter path in a fresh anonymous sandboxed Chromium instance. It omits the bookmark's query and fragment. Source sites see the server request. No Kindle credentials, library details or source cookies are supplied. Browser responses and extracted chapter text never enter the sync database.
- Fastify limits each instance to two concurrent renders. The server retains only the latest navigation token and associated bookmark information in the existing Kindle session. Signing out or replacing the chapter invalidates the previous token. A server restart or session expiry also ends online access. Close the reader when sharing a device, since signing out elsewhere cannot erase an already delivered page.

### Where the reader gets its data

![Fastify sends the whole chapter once. The Kindle turns pages locally and sends a separate form to advance the synced bookmark.](kindle-reader-architecture.svg)

| Data | Where it lives | What Kindle uses |
| --- | --- | --- |
| Account library | Browser storage or the Apple app’s SQLite database, synced to PostgreSQL `sync_states.state` | The [library view](../server/kindle/library.js) selects a subset. Cover URLs, tags, ratings and older history can exist even when absent from the shelf. |
| Public chapter index | PostgreSQL `chapter_catalog.snapshot` for supported, recently checked works | [Chapter counts](../server/chapter-catalog.js) use public identifiers. The [snapshot](../src/lib/chapter-catalog.js) has up to 5,000 keys and the 20 most recent entries with links, labels and publication dates. It has no chapter body. |
| Compatibility observations | [Scanner](../scripts/scan-kindle.mjs) report artifacts and a reviewed compatibility flag in the site adapter | The shelf checks the flag. Scans do not supply saved text to the reader. |
| Original page and scripts | Temporary [Chromium session](../server/kindle/chromium.js) during an online chapter request | The existing site registry, parser files and `readerRoot` locate the text. The browser closes after extraction. |
| Chapter text, including unread pages | The [HTML document](../server/kindle/views.js) in the Kindle browser | Fastify paginates and escapes the text during the request. Each paragraph appears once. The reader retains no chapter text on the server after responding. |
| Page and text size | Fragment link and checkbox in the open document | [CSS](../server/kindle/kindle.css) selects the current section and text size. The size choice accompanies an explicit advance so the next chapter can use it. |
| Next-chapter navigation | [Kindle session](../server/kindle/reader.js) in Fastify memory | When there is a next link, the session holds an opaque token, library, book and record IDs, the work identity, and the current and validated next URLs. No separate chapter cache or page lookup is needed. |
| Saved chapter | The existing [bookmark editor](../server/kindle/library.js) and [sync writer](../server/sync-push.js) update the account state and mutation log | Explicit successful advance records the chapter URL and label with the checkpoint. A later sync brings that change to installed devices. Chapter text and page number stay out of the mutation. |

**Read** submits the book ID and CSRF token to `POST /kindle/read`. Fastify resolves the bookmark from the authenticated account and returns the full document directly with `Cache-Control: private, no-store`. Links such as `#p2` change the visible section in that document. They send no requests to the API or source. The reader does not use persistent browser storage.

**Next chapter & save** submits the opaque token and CSRF token. Fastify resolves the validated next link from the session. It checks the stored bookmark, loads the destination and verifies the work before calling `saveEdit`. The write checks the library identity and sequence inside the transaction. Page turns and failed chapter loads do not create checkpoints.

### Reuse before production

Keep authentication, book selection and writes in Fastify. Isolate browser execution behind the existing `renderChapter` function boundary. Only the validated public URL needs to enter the renderer. Return plain paragraphs, the work URL, chapter label and candidate next link. The renderer needs no user record, session cookie or database access.

The scanner and reader already load the site registry and page parsers. Their checks for blocked pages and visible content are separate. Share those checks before rollout, keeping each consumer’s decision separate. An inconclusive scan leaves **Open** available, while a reader needs actual prose before it can show or save a chapter.

### Local development

Use a host checkout with development dependencies, a disposable database and the local Keycloak realm. Set `DATABASE_URL`, `KEYCLOAK_ISSUER` and `KEYCLOAK_AUDIENCE` for that environment. Use a database reachable from the host. The default Compose database is private to its network.

```sh
npx playwright install chromium
KINDLE_READER_ENABLED=1 PORT=8794 node server/index.js
```

Open [the local reader](http://localhost:8794/kindle) and pair as above. The flag defaults to off. The current production API image omits Playwright and Chromium. Keep the flag off there. A production rollout needs an isolated renderer with restricted network egress and resource limits, plus testing on a physical Paperwhite.

Run `node --test tests/kindle-reader.test.mjs` for route and policy checks. Set `CATALOG_TEST_DATABASE_URL` to include bookmark transactions. Run `npm run test:e2e -- tests/e2e/kindle-reader.spec.js` to test rendering and JavaScript-free navigation without contacting a novel site.

## Deployment and checks

The existing API image serves HTML at `/kindle`. No store build, new domain, database migration or change to the versioned sync contract is required. The normal deployment runs `scripts/configure-keycloak.sh` to create the device-only `novel-tracker-kindle` client on existing realms. Fresh realms include it on import. This client uses the basic scope and has no extension API audience.

Production requires HTTPS. The server validates the ID token, discards the tokens and stores an opaque browser session in memory for up to eight hours. Sign out on the Kindle when sharing a device. An API restart requires pairing again. Multiple API replicas would need sticky routing or shared session storage.

For a fresh local test stack, follow [the local setup](testing-locally.md) and run
`npm run test:e2e -- tests/e2e/kindle.spec.js`. The test uses two browser contexts, disables JavaScript on the simulated Kindle, and verifies the saved chapter through the sync API. For manual testing, open `http://localhost:8792/kindle`. Use a second browser on the same computer for the verification address with the seeded `e2e-tester` account. The default local stack binds to loopback, so a physical phone or Kindle cannot use those localhost addresses.

For a hardware check after rollout, verify QR scanning, cookie persistence after sleep, returning from an external chapter and a manual bookmark round trip to another device. With the reader enabled, open a long chapter, disable Wi-Fi, change text size, scroll and turn pages in both directions. Reconnect before advancing, then check the synced chapter on a second device.
