import { siteForUrl, siteParserFiles } from "../sites/index.js";

/** Unsupported pages get only the generic manual-save extractor. */
export function parserFilesForUrl(url) {
  const site = siteForUrl(url);
  return siteParserFiles(site ? [site] : []);
}

// All three manual save paths use the same per-host selection as the manifest.
// Inject even on a supported tab since it may predate the extension install.
export async function readTabMetadata(scripting, tab) {
  const target = { tabId: tab.id };
  await scripting.executeScript({ target, files: parserFilesForUrl(tab.url) });
  const [result] = await scripting.executeScript({
    target,
    func: () => globalThis.NovelTrackerPageMetadata.extractPageMetadata()
  });
  return result?.result;
}
