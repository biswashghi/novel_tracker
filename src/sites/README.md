# Sites

Everything Novel Tracker knows about one website lives in one folder,
`src/sites/<id>/`, and the rest of the extension reads it from the registry in
`index.js`.

| File | Runs in | Holds |
|---|---|---|
| `site.js` | background, build, tests (an ES module) | the site's `id`, display `name`, `hosts`, and anything done for the site outside the page, such as its new-chapters source |
| `parser.js` | the reader's page (a classic script) | how to read a chapter page: novel title, chapter label, novel page, cover |

They are two files because they run in two places: content scripts can't be
ES modules, and the background never sees a page's DOM.

## What is derived, so you don't edit it

From `SITES` in `index.js`:

- the built manifest's host permissions, content-script matches and parser
  scripts (`withSiteEntries`, applied by `scripts/build.mjs`; `src/manifest.json`
  holds only what isn't per site);
- the parser files the popup and save shortcut inject (`PARSER_FILES`);
- the sites checked for new chapters, and the caption naming them in Settings.

## Adding a site

1. Create `src/sites/<id>/site.js`:

   ```js
   export default {
     id: "example",          // the folder name
     name: "Example Novels", // as the README and the layout fixtures name it
     hosts: ["example.com"]  // matched with subdomains; `subdomains: false` to opt out
   };
   ```

2. Create `src/sites/<id>/parser.js`. Prefer a rule set, which is data (see
   `registerRuleSet` in `src/lib/parser-core.js`, and `royalroad/parser.js`):

   ```js
   (function () {
     NovelTrackerParserCore.registerRuleSet({
       id: "example",
       hostnames: ["example.com"],
       path: { anchor: "novel", min: 3, captures: { novelSlug: 1, chapterSlug: -1 } },
       fields: {
         title: [{ text: [".novel-title"] }, { slug: "novelSlug" }],
         novelHomeUrl: [{ path: "/novel/{novelSlug}" }],
         lastReadChapterLabel: [{ text: [".chapter-title", "h1"] }, { slug: "chapterSlug" }],
         coverImageUrl: [{ og: "image" }]
       }
     });
   })();
   ```

   Use `registerSiteParser({ id, hostnames, parse })` only when a page needs
   logic a rule set can't express (see `archiveofourown/parser.js`).

3. Add the site to `SITES` in `index.js`. Its position is the parser load order.

4. Add it where people read about it: the "Supported Site Profiles" list in
   the root `README.md`, the app's list in
   `safari-native/SafariAppViewController.swift`, and two or three real
   chapters in `tests/e2e/live/site-layouts.fixtures.js`.

`npm test` checks every step: `tests/sites.test.mjs` fails until the parser
agrees with `site.js` and the site is documented and covered by the nightly
layout check, and `tests/safari-app-sites.test.mjs` until the app lists it.

## New chapters (optional)

A site that publishes its chapter list somewhere fetchable without cookies
can add `newChapters` to `site.js` (see `royalroad/site.js`):

- `feedUrl(novel)`: the URL to fetch, or `""` when the novel has no usable id;
- `chapterKey(url)`: the id that names a chapter in both the reader's chapter
  URL and the feed, so "N new" can be counted exactly;
- `parse(body, feedUrl)`: `[{ key, url, label, publishedAt }]`, oldest first.
- `newKeys` (optional): which of those are new. The default, `afterBookmark`,
  suits a list in reading order. A list in publish order, where a batch can
  come out of order, uses `unreadSinceFirstRead` (see `royalroad/site.js`).
  Both are in `helpers.js`.

Shared helpers are in `helpers.js`. Name the site in the new-chapters
paragraph of `docs/privacy-policy.md`; the site test checks that too.
