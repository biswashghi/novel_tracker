import { mkdir, readFile, rm } from "node:fs/promises";
import { buildBrowser, run } from "./package-browser.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist-firefox");
const releaseDir = path.join(root, "release");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

const effectiveVersion = await buildBrowser("firefox", pkg.version);

const manifest = JSON.parse(await readFile(path.join(distDir, "manifest.json"), "utf8"));
const gecko = manifest.browser_specific_settings?.gecko;
if (manifest.version !== effectiveVersion) throw new Error(`Firefox manifest version ${manifest.version} does not match expected version ${effectiveVersion}`);
if (gecko?.id !== "novel-tracker@bghimire.com") throw new Error("Firefox package is missing its stable add-on ID");
if (!manifest.browser_specific_settings?.gecko_android) throw new Error("Firefox Android compatibility is not declared");

await mkdir(releaseDir, { recursive: true });
const zipPath = path.join(releaseDir, `${pkg.name}-firefox-${effectiveVersion}.zip`);
await rm(zipPath, { force: true });
await run("zip", ["-r", zipPath, ".", "-x", "*.DS_Store", "__MACOSX/*"], { cwd: distDir });

console.log(`Created Firefox AMO package at ${zipPath}`);
