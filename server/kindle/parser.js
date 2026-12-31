import { readFile } from "node:fs/promises";
import { siteParserFiles } from "../../src/sites/index.js";

// Preserve the extension's load order when injecting one combined script.
export async function parserSource(site) {
  const files = siteParserFiles([site]);
  const sources = await Promise.all(files.map(file => readFile(new URL("../../src/" + file, import.meta.url), "utf8")));
  return sources.join("\n;\n");
}
