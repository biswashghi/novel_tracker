# Site adapters

Each supported website owns a folder in `src/sites/<id>/` and a matching test
folder in `tests/sites/<id>/`. Register it once in `SITES` in `index.js`.

| File | Responsibilities |
|---|---|
| `site.js` | Site identity, URL keys, optional ordinal rules and backend policy |
| `parser.js` | Page metadata, auto-progress eligibility, reader boundaries and readiness |
| `chapters.js` | Optional public source URL, response parser and ordering |

## Loading

The build derives host permissions and a separate content-script match group
for each site. A supported page loads the shared parser core, one matching
parser, the metadata extractor and the progress script. The popup, save shortcut
and context menu select that same parser by tab URL. Unsupported web pages use
only the generic extractor and core on explicit manual saves.

For a parser shared across related sites, set `parserHelper` to load its
classic script before the matching parser. A separate public API hostname
belongs in `sourceHost`. It gets fetch permission only and never matches
a reader page. Snapshot links must point to the reader host.

The background, library and API use the complete registry of ES modules
because they handle multiple works across sites. They do not execute reader
DOM scripts. Only the selected source fetches a public list for an eligible
book. No website-specific lists belong in the manifest or scheduler.

## Adding a site

1. Create `src/sites/<id>/site.js` with the public URL rules. Keep IDs as
   strings, including long numeric IDs. An unknown ID is an empty string.
   A creator or author ID alone cannot identify a work.

   ```js
   import { defineSite } from "../defaults.js";
   import { pathId } from "../helpers.js";

   export default defineSite({
     id: "example",
     name: "Example Novels",
     hosts: ["example.com"],
     identity: {
       work: pathId(/^\/novel\/(\d+)/),
       chapter: pathId(/\/chapter\/(\d+)/)
     },
     policy: { reason: "No verified public chapter list." }
   });
   ```

   Set `subdomains: false` in both the adapter and the page parser for an
   exact-host match. The extension prefers strong work IDs when both records
   resolve. Ambiguous records retain the existing library heuristics.
   `identity.ordinal(label, url, parse)` can refine the shared ordinal parser.
   Keep database identifiers out of chapter numbers. Client and server share the
   same identity matcher. Existing saved URLs and mapped IDs remain intact.

   Declare `kindleReader` for every new site. Start an unverified public text
   site with `kindleReader: { enabled: false }` to run Lightpanda checks
   without offering Read. Enable it with `kindleReader: true` or remove
   `enabled: false` from its options after review. Use `kindleReader: false`
   for sources that should never be fetched by the text reader. The new-site
   workflow checks the browser independently. API deployment repeats the
   reader check from the VPS for new configurations and activations. Every
   public chapter in `live.js` must load there to enable Read. See
   [Kindle support](../../docs/kindle.md#reader-compatibility).
   The isolated renderer reuses the page parser and reads visible paragraphs
   inside its reader container. Only exact registered hosts are reachable.
   For pages with several chapters, a parser can implement
   `readerContent(root, visible)` to return `{ paragraphs, next }` from the
   selected chapter. Return the visible next link element or leave it undefined
   to stop there. See the [shared threadmark parser](../lib/threadmark-parser.js).
   Use `kindleReader: { extraHosts: ["www.example.com"] }` for a verified
   alternate chapter hostname. The separate `kindleCompatible` flag governs
   whether the original site works directly in the Kindle browser.

2. Create `parser.js` as a classic script. Use `registerRuleSet` for selector
   and path rules, or `registerSiteParser` for a custom `parse(context)`.
   Return `isChapterPage: false` on indexes and locked previews. For dynamic
   layouts return `autoProgressReady: false` until the metadata is usable.
   Set `readinessAttempts` for slower readers. The content script checks for
   URL-only navigation during its existing reading-time tick.

   ```js
   (function () {
     NovelTrackerParserCore.registerRuleSet({
       id: "example",
       hostnames: ["example.com"],
       reader: ".chapter-content",
       path: { anchor: "novel", min: 4, captures: { work: 1 } },
       fields: {
         title: [{ text: [".novel-title"] }],
         novelHomeUrl: [{ path: "/novel/{work}" }],
         lastReadChapterLabel: [{ text: [".chapter-title", "h1"] }],
         coverImageUrl: [{ og: "image" }]
       }
     });
   })();
   ```

   `reader` can be a selector or a function of the document and URL. It should
   return the current chapter container, excluding controls, navigation,
   comments and neighboring chapters. Missing or hidden containers retain
   whole-page measurements. Reading time and the mostly-read threshold use
   these bounds. Continue opens the saved chapter URL.

   When the URL is a chapter but the reader has not finished loading, return
   `{ autoProgressReady: false }` for a bounded retry. Return `null` for
   navigation pages. Set `delayed: true` in the browser fixture to exercise
   a header that appears after the first progress check.

3. Register the site in `index.js` and update the root README. Safari packaging
   generates the app’s site list from the same registry.

4. Add `parser.test.mjs`, `reader.js` and `live.js` under `tests/sites/<id>/`.
   Use the shared parser harness, synthetic reader markup and public layout
   samples. The browser suite substitutes `{n}` and `{body}` in the synthetic
   fixture. Keep real chapter prose, credentials and cookies out of tests.
   Provide `source.js` only for a verified source.

## Public chapter discovery

Export `chapters` from `chapters.js` and pass it to `defineSite` as
`newChapters`. Supply a fixed HTTPS `buildUrl(id)` and a
`parse(body, feedUrl)` returning ordered entries with `key`, `url`, `label`
and `publishedAt`. The adapter derives the reader and feed keys from the same
identity rules. Use `idPattern` for slugs and `homeOnly` when chapter URLs do
not identify the work. Default ordering counts entries after the bookmark.
Use `ordering: "publication"` when the feed can publish chapters out of
sequence. The extension checks reading history for those sources. Limited
feeds use the common ordinal and publication date fallback.

Use `slowIndexPolicy` for a six-hour minimum refresh and 90 seconds between
requests, or specify a policy with `minimumMinutes`, `spacingSeconds`, `timeoutSeconds`
and `conditional`. Shared limits require at least 60 minutes per successful
refresh and 30 seconds between backend requests to the same site. Timeout is
at most 25 seconds. Conditional requests default to enabled. Sources still
require deployment opt-in. Sites without a source supply a reason and make
no chapter-list requests. Update the privacy policy when enabling a source.

## Verification

- `npm test` checks registry parity, fixtures, identities and source policies.
- `npm run build && npm run test:e2e -- tests/e2e/site-progress.spec.js`
  checks which script loaded, popup saving, auto-progress, history and index
  protection in Chromium.
- `npm run test:e2e:layouts` checks public pages. The nightly job also probes
  public sources and writes `site-health.md` and `site-health.json`, separating
  scoped readers, whole-page fallbacks, excluded pages and skipped samples.
