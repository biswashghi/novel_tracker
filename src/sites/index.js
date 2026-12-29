// Every supported site, in display order. A site is a folder:
//   site.js    its id, name and hosts, plus anything the background does for it
//              (a new-chapters source); a plain module, imported here
//   parser.js  reads a chapter page; a classic script that runs in the page
// The manifest's site entries, the parser load list and the new-chapters
// sources are all derived from this list. See src/sites/README.md.

import royalroad from "./royalroad/site.js";
import patreon from "./patreon/site.js";
import wuxiaworld from "./wuxiaworld/site.js";
import novelbin from "./novelbin/site.js";
import scribblehub from "./scribblehub/site.js";
import creativenovels from "./creativenovels/site.js";
import lightnovelstranslations from "./lightnovelstranslations/site.js";
import shintranslations from "./shintranslations/site.js";
import chikari from "./chikari/site.js";
import archiveofourown from "./archiveofourown/site.js";
import wattpad from "./wattpad/site.js";
import webnovel from "./webnovel/site.js";
import novelfire from "./novelfire/site.js";
import novelfull from "./novelfull/site.js";
import readnovelfull from "./readnovelfull/site.js";

import honeyfeed from "./honeyfeed/site.js";
import relibrary from "./relibrary/site.js";
import konkon from "./konkon/site.js";
import fanfiction from "./fanfiction/site.js";
import tapas from "./tapas/site.js";
import spacebattles from "./spacebattles/site.js";
import sufficientvelocity from "./sufficientvelocity/site.js";
import wanderinginn from "./wanderinginn/site.js";
import syosetu from "./syosetu/site.js";
import kakuyomu from "./kakuyomu/site.js";
import webtoons from "./webtoons/site.js";

import freewebnovelnet from "./freewebnovelnet/site.js";
import freewebnovel from "./freewebnovel/site.js";
import novelphoenix from "./novelphoenix/site.js";
import vanishintofiction from "./vanishintofiction/site.js";
import fringecapybara from "./fringecapybara/site.js";
import vmnovels from "./vmnovels/site.js";
import borntobenovel from "./borntobenovel/site.js";
import fenrirealm from "./fenrirealm/site.js";
import peachesatdusk from "./peachesatdusk/site.js";
import jadefishing from "./jadefishing/site.js";
import wtrlab from "./wtrlab/site.js";
import chrysanthemum from "./chrysanthemum/site.js";
import botitranslation from "./botitranslation/site.js";
import empirenovel from "./empirenovel/site.js";

export const SITES = Object.freeze([
  royalroad, patreon, wuxiaworld, novelbin, scribblehub, creativenovels, lightnovelstranslations, shintranslations, chikari, archiveofourown, wattpad, webnovel, novelfire, novelfull, readnovelfull,
  honeyfeed, relibrary, konkon, fanfiction, tapas, spacebattles, sufficientvelocity, wanderinginn, syosetu, kakuyomu, webtoons,
  freewebnovelnet, freewebnovel, novelphoenix, vanishintofiction, fringecapybara, vmnovels,
  borntobenovel, fenrirealm, peachesatdusk, jadefishing, wtrlab, chrysanthemum, botitranslation, empirenovel
]);

/** The manifest match pattern for each site: its hosts, and their subdomains unless a site opts out. */
export function siteMatchPatterns(sites = SITES) {
  return sites.flatMap((site) => site.hosts.map((host) => (site.subdomains === false ? `https://${host}/*` : `https://*.${host}/*`)));
}

/** Scripts that make up the page parser, in load order: the shared core, selected parsers, then the extractor. */
export function siteParserFiles(sites = SITES) {
  const helpers = new Set(sites.map((site) => site.parserHelper).filter(Boolean));
  return ["lib/parser-core.js", ...helpers, ...sites.map((site) => `sites/${site.id}/parser.js`), "lib/page-metadata.js"];
}

/**
 * The manifest with every site's entries filled in: host permissions, then
 * content-script matches and scripts. src/manifest.json holds only what isn't
 * per site; scripts/build.mjs applies this to the built copy.
 */
export function withSiteEntries(manifest, sites = SITES) {
  const patterns = siteMatchPatterns(sites);
  const [contentScript, ...otherScripts] = manifest.content_scripts;
  return {
    ...manifest,
    host_permissions: [...patterns, ...sites.filter((site) => site.sourceHost).map((site) => `https://${site.sourceHost}/*`), ...(manifest.host_permissions || [])],
    content_scripts: [
      ...sites.map((site) => ({
        ...contentScript,
        matches: siteMatchPatterns([site]),
        js: [...siteParserFiles([site]), ...contentScript.js]
      })),
      ...otherScripts
    ]
  };
}

/** Match the same hostname boundary as the generated manifest. */
export function siteForUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return SITES.find((site) => site.hosts.some((host) =>
      url.hostname === host || (site.subdomains !== false && url.hostname.endsWith("." + host)))) || null;
  } catch {
    return null;
  }
}

/** Whether the content script follows the reader there; it runs on https pages only. */
export function isAutoTrackedUrl(value) {
  return Boolean(siteForUrl(value)) && new URL(value).protocol === "https:";
}
