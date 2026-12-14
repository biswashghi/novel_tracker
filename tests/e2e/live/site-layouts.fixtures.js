// Seed novels for the daily site layout check (site-layouts.spec.js).
//
// Every supported site gets two or three real chapters. For each one the
// check loads the live page, runs the extension's own parsers against it, and
// compares the result with what is recorded here. `layout` lists the page
// elements the site's parser reads; if a site redesigns, those go missing (or
// the parsed values drift) and the check fails before readers notice.
//
// Expected values are exact strings unless they are a RegExp. Use a RegExp
// only where the site itself changes the text over time (Patreon moves posts
// between tiers and rewrites the "[T3]" suffix as it does).
//
// When a chapter disappears or a site renames one on purpose, re-run
// `npm run test:e2e:layouts`, confirm the new values in a browser, and update
// the entry.
//
// `unverified: true` marks entries that could not be loaded while they were
// written (the site blocked the author's network). The check still loads them
// but only asserts what the URL alone determines, plus that the parser
// produced a title and chapter label. Replace them with fully recorded entries
// the first time the scheduled run reaches the site.

import { SITES } from "../../../src/sites/index.js";

const layouts = await Promise.all(SITES.map(async ({ id }) =>
  (await import(`../../sites/${id}/live.js`)).default));
export const SITE_LAYOUT_FIXTURES = layouts.flat();
