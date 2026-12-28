import { mkdir, readFile, rm } from "node:fs/promises";
import { buildBrowser, run } from "./package-browser.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const distDir = path.join(root, "dist");
const releaseDir = path.join(root, "release");
const packageJsonPath = path.join(root, "package.json");
const manifestPath = path.join(distDir, "manifest.json");

async function assertFile(pathname) {
  await readFile(pathname);
}

const pkg = JSON.parse(await readFile(packageJsonPath, "utf8"));

const effectiveVersion = await buildBrowser("chrome", pkg.version);

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (manifest.version !== effectiveVersion) {
  throw new Error(`Manifest version ${manifest.version} does not match expected version ${effectiveVersion}`);
}

for (const size of ["16", "32", "48", "128"]) {
  await assertFile(path.join(distDir, "icons", `icon-${size}.png`));
}

await mkdir(releaseDir, { recursive: true });
const zipName = `${pkg.name}-${effectiveVersion}.zip`;
const zipPath = path.join(releaseDir, zipName);
await rm(zipPath, { force: true });

await run("zip", ["-r", zipPath, "."], {
  cwd: distDir
});

console.log(`Created Chrome Web Store package at ${zipPath}`);
