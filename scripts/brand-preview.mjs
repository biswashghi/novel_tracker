// A review sheet for the brand: the exact PNGs the build ships, at their real
// pixel sizes on light and dark toolbars, zoomed to check edges, and the app
// icon. Embedded in the listing gallery every PR uploads, and on its own with
//   npm run brand:preview   -> build/brand/preview.html
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { iconPng } from "./brand.mjs";

const TOOLBAR_SIZES = [16, 32, 48, 128];
const TOOLBARS = [
  ["Light toolbar", "#f6f3ee", "#1b2025"],
  ["Dark toolbar", "#1f252a", "#f7f2ea"]
];

const dataUrl = (png) => `data:image/png;base64,${png.toString("base64")}`;

export async function brandPreviewSection() {
  const icons = Object.fromEntries(await Promise.all(TOOLBAR_SIZES.map(async (size) => [size, dataUrl(await iconPng(size))])));
  const appIcon = dataUrl(await iconPng(1024, true));
  const strip = ([label, background, color]) =>
    `<div class="brand-strip" style="background:${background};color:${color}"><span>${label}</span>` +
    TOOLBAR_SIZES.map((size) => `<figure><img src="${icons[size]}" width="${size}" height="${size}" alt=""><figcaption>${size} px</figcaption></figure>`).join("") +
    "</div>";
  const zoomed = [16, 32]
    .map((size) => `<figure><img class="pixelated" src="${icons[size]}" width="${size * 4}" height="${size * 4}" alt=""><figcaption>${size} px at 4×</figcaption></figure>`)
    .join("");
  return [
    "<style>.brand-strip{display:flex;align-items:end;gap:24px;padding:14px 18px;border-radius:10px;margin:0 0 12px}",
    ".brand-strip span{width:110px;font-size:13px}.brand-strip figure,.brand-zoom figure{margin:0;text-align:center;font-size:12px}",
    ".brand-zoom{display:flex;align-items:end;gap:24px}.pixelated{image-rendering:pixelated}</style>",
    "<h2>Brand</h2>",
    "<p>The icons the build ships, at real size. Check the small sizes for legibility and stray edges.</p>",
    ...TOOLBARS.map(strip),
    `<div class="brand-zoom">${zoomed}<figure><img src="${appIcon}" width="256" height="256" alt=""><figcaption>App icon (1024 px, shown at 256)</figcaption></figure></div>`
  ].join("");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "build", "brand");
  await mkdir(out, { recursive: true });
  const page = `<!doctype html><meta charset="utf-8"><title>Novel Tracker brand preview</title>
<style>body{margin:4vw;background:#fcf7ec;color:#11343c;font:16px system-ui}h2{font-family:Georgia,serif}</style>
${await brandPreviewSection()}`;
  await writeFile(path.join(out, "preview.html"), page);
  console.log(`Wrote ${path.join(out, "preview.html")}`);
}
