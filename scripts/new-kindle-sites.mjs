import { pathToFileURL } from "node:url";
import { SITES } from "../src/sites/index.js";

// Compare registrations, not file names. Editing a parser or an existing
// adapter (including confirming a device result) must never trigger a visit.
export function newSiteIds(previous, current) {
  const registered = new Set(previous.map((site) => site.id));
  return [...new Set(current.map((site) => site.id))].filter((id) => !registered.has(id));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Fail closed if the base checkout is missing. Never default to a full scan.
  const { SITES: previous } = await import("../build/previous/src/sites/index.js");
  console.log(JSON.stringify(newSiteIds(previous, SITES)));
}
