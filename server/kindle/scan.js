import { setTimeout as delay } from "node:timers/promises";
import { siteForUrl } from "../../src/sites/index.js";
import { chapterUrl, loadChapter } from "./chapter.js";
import { renderChapter } from "./client.js";

// Compare with the last deployed registry, even when several pushes shipped
// together. null means extraction was excluded, false means scan-only.
export function pendingReaders(sites, previous) {
  if (previous === "first-install") return sites.filter(site => site.kindleReader);
  if (!Array.isArray(previous) || !previous.length) throw new Error("Invalid previous Kindle registry");
  const prior = new Map(previous);
  if (prior.size !== previous.length || previous.some(([id, enabled]) =>
    typeof id !== "string" || !id || !(enabled === null || typeof enabled === "boolean"))) {
    throw new Error("Invalid previous Kindle registry");
  }
  return sites.filter(({ id, kindleReader }) => kindleReader &&
    (prior.get(id) == null || (kindleReader.enabled && !prior.get(id))));
}

// GitHub and the VPS use the same isolated worker and the API's validation.
export async function probeChapter({ url, label }, render = renderChapter) {
  const chapter = chapterUrl(url);
  if (!chapter) return "Ineligible URL";
  return await loadChapter(chapter, render, typeof label === "string" ? label : "") ? "Readable" : "Unverified";
}

export async function checkReaders(sites, samples, report, render = renderChapter) {
  const failed = [];
  for (const site of sites) {
    const novels = samples[site.id];
    if (!Array.isArray(novels) || !novels.length) throw new Error("Missing Kindle samples for " + site.id);
    let passed = 0;
    for (const [i, novel] of novels.entries()) {
      // An ineligible path is stripped at build time and counts as a failed sample.
      if (novel.url && siteForUrl(novel.url)?.id !== site.id) throw new Error("Unexpected Kindle sample for " + site.id);
      if (i) await delay(1000);
      if (await probeChapter(novel, render) === "Readable") passed++;
    }
    report({ id: site.id, enabled: site.kindleReader.enabled, passed, total: novels.length });
    if (site.kindleReader.enabled && passed !== novels.length) failed.push(site.id);
  }
  if (failed.length) throw new Error("Cannot enable Read for " + failed.join(", ") +
    ". Keep kindleReader.enabled false until all VPS samples pass.");
}
