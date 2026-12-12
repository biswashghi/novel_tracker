import { existsSync } from "node:fs";
import { duoProfiles } from "./duo-layouts.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { svg, mark, iconPng, iconSvg } from "./brand.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = resolve(process.env.NOVEL_TRACKER_ARTWORK_DIR || resolve(root, "build/brand")) + "/";
await mkdir(dir, { recursive: true });
const outputs = [];
async function save(name, w, h, source, data, opaque = false) {
  await writeFile(dir + name + ".svg", source);
  const meta = await sharp(data).metadata();
  if (
    meta.width !== w ||
    meta.height !== h ||
    (opaque && !(await sharp(data).stats()).isOpaque)
  )
    throw Error(name);
  outputs.push({
    name,
    w,
    h,
    sha256: createHash("sha256").update(data).digest("hex"),
  });
  await writeFile(dir + name + ".png", data);
}
for (const size of [16, 32, 48, 128, 512, 1024])
  await save(
    "icon-" + size,
    size,
    size,
    iconSvg(size, size === 1024),
    await iconPng(size, size === 1024),
    size === 1024,
  );

async function render(name, w, h, body) {
  const source = svg(w, h, body);
  const data = await sharp(Buffer.from(source), { density: 144 })
    .resize(w, h)
    .removeAlpha()
    .png()
    .toBuffer();
  await save(name, w, h, source, data, true);
}

const title = (x, y, s, str, italic = false) =>
  `<text x="${x}" y="${y}" fill="${italic ? "#B64C30" : "#11343C"}" font-family="Georgia, serif" font-style="${italic ? "italic" : "normal"}" font-size="${s}" letter-spacing="-1.5">${str}</text>`;
function promo(small) {
  const w = small ? 440 : 1400,
    h = small ? 280 : 560;
  const waves = Array.from(
    { length: 22 },
    (_, i) =>
      `<path fill="none" stroke="#BC8145" stroke-width="1" opacity=".32" d="M-10 ${h - 22 + i * 5} Q${w * 0.3} ${h - 100 + i * 9} ${w * 0.6} ${h + 20 - i * 2} T${w + 20} ${small ? h - 28 - i * 2 : h - 112 - i * 8}"/>`,
  ).join("");
  return `<rect width="${w}" height="${h}" fill="#FCF3DF"/>${waves}
 ${
   small
     ? `<g transform="translate(170 28)">${mark()}</g>${title(79, 185, 48, "Novel Tracker")}<text x="220" y="222" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="18" fill="#244B4C">Pick up where you left off.</text>`
     : `<g transform="translate(902 88) scale(3.84)">${mark()}</g>
 <text x="98" y="116" font-family="Helvetica, sans-serif" font-size="24" font-weight="bold" letter-spacing="5" fill="#16424B">NOVEL TRACKER</text>
 ${title(90, 253, 110, "Every story,")}${title(90, 368, 110, "bookmarked.", true)}
 <text x="98" y="444" font-family="Helvetica, sans-serif" font-size="28" fill="#244B4C">Save your chapter. Sync your library. Keep reading.</text>`
 }`;
}
await render("small-promo-tile-440x280", 440, 280, promo(true));
await render("marquee-promo-tile-1400x560", 1400, 560, promo(false));

// App Store product page creative assets (iOS/iPadOS 27 and later), laid out
// like the marquee promo tile. Waves run full bleed; the label, title, tagline
// and mark stay inside Apple's art safe area, the part every crop keeps.
function creative(w, h, safe) {
  const k = h / 560;
  const waves = Array.from(
    { length: 22 },
    (_, i) =>
      `<path fill="none" stroke="#BC8145" stroke-width="${k}" opacity=".32" d="M-10 ${h - 22 * k + i * 5 * k} Q${w * 0.3} ${h - 100 * k + i * 9 * k} ${w * 0.6} ${h + 20 * k - i * 2 * k} T${w + 20} ${h - 112 * k - i * 8 * k}"/>`,
  ).join("");
  const markSize = safe.h * 0.9;
  const markX = safe.x + safe.w - markSize;
  const markY = safe.y + (safe.h - markSize) / 2;
  const column = safe.w - markSize - safe.w * 0.05;
  // Georgia's "bookmarked." is about 5.8 em wide; the tagline about 23.
  const size = Math.min(safe.h * 0.25, column / 6.1);
  const tagline = Math.min(size * 0.255, column / 23.5);
  const line1 = safe.y + safe.h * 0.42;
  const line2 = line1 + size * 1.05;
  return `<rect width="${w}" height="${h}" fill="#FCF3DF"/>${waves}
 <text x="${safe.x + size * 0.07}" y="${safe.y + safe.h * 0.13}" font-family="Helvetica, sans-serif" font-size="${size * 0.22}" font-weight="bold" letter-spacing="${size * 0.045}" fill="#16424B">NOVEL TRACKER</text>
 ${title(safe.x, line1, size, "Every story,")}${title(safe.x, line2, size, "bookmarked.", true)}
 <text x="${safe.x + size * 0.07}" y="${line2 + size * 0.72}" font-family="Helvetica, sans-serif" font-size="${tagline}" fill="#244B4C">Save your chapter. Sync your library. Keep reading.</text>
 <g transform="translate(${markX} ${markY}) scale(${markSize / 100})">${mark()}</g>`;
}
await render("app-store-header-3840x1646", 3840, 1646, creative(3840, 1646, { x: 1097, y: 493, w: 1646, h: 661 }));
await render("app-store-search-results-3840x2560", 3840, 2560, creative(3840, 2560, { x: 836, y: 765, w: 2168, h: 1030 }));
await writeFile(dir + "manifest.json", JSON.stringify(outputs, null, 2) + "\n");

// Inspect the current captures without ever writing into the checkout.
const captures = process.env.NOVEL_TRACKER_CAPTURE_DIR || resolve(root, "store-assets/app-store");
const sets = { ios: [1284, 2778], ipad: [2064, 2752], macos: [2880, 1800] };
// Keep both native display sets together. A browser preview must never be
// selected for upload or mixed into a native screenshot set.
const duo = duoProfiles();
if (
  duo.some(({ folder }) =>
    existsSync(resolve(captures, folder)),
  )
) {
  for (const { folder, size } of duo) {
    sets[folder] = size.split("x").map(Number);
    if (!existsSync(resolve(captures, folder)))
      throw Error("Missing native captures for " + folder);
  }
}
const report = [];
const issues = [];
const inputs = [];
let top = 0;
for (const [platform, [width, height]] of Object.entries(sets)) {
  const folder = resolve(captures, platform);
  const names = (await readdir(folder))
    .filter((n) => /\.(png|jpe?g)$/i.test(n))
    .sort();
  if (names.length !== 8) issues.push(platform + " expected eight captures");
  const thumb = Math.min(288, Math.floor((300 * width) / height));
  const th = Math.round((height * thumb) / width);
  const hashes = new Set();
  for (const [index, name] of names.entries()) {
    const data = await readFile(resolve(folder, name));
    const meta = await sharp(data).metadata();
    const stats = await sharp(data).resize(128).png().toBuffer();
    if (
      (await sharp(stats).stats()).channels.every(
        (channel) => channel.stdev < 2,
      )
    )
      issues.push(platform + "/" + name + " blank image");
    const hash = createHash("sha256").update(data).digest("hex");
    const id = platform + "/" + name;
    if (
      meta.width !== width ||
      meta.height !== height ||
      meta.format !== "jpeg"
    )
      issues.push(id + " dimensions or format");
    if (!name.startsWith(String(index + 1).padStart(2, "0") + "-"))
      issues.push(id + " sequence");
    if (hashes.has(hash)) issues.push(id + " duplicate");
    hashes.add(hash);
    report.push({ id, width: meta.width, height: meta.height, sha256: hash });
    const left = 20 + (index % 4) * 309,
      y = top + Math.floor(index / 4) * (th + 50);
    inputs.push({
      input: await sharp(data).resize(thumb, th).png().toBuffer(),
      left: left + Math.floor((288 - thumb) / 2),
      top: y + 12,
    });
    inputs.push({
      input: Buffer.from(
        svg(
          288,
          26,
          `<text x="144" y="18" text-anchor="middle" font-size="15" fill="#12353B" font-family="Helvetica, sans-serif">${id.replace(/[^a-z0-9./_-]/gi, "")}</text>`,
        ),
      ),
      left,
      top: y + th + 15,
    });
  }
  top += Math.ceil(names.length / 4) * (th + 50) + 20;
  if (platform.startsWith("duo-")) {
    const destination = resolve(dir, platform);
    await mkdir(destination, { recursive: true });
    for (const name of names)
      await writeFile(
        resolve(destination, name),
        await readFile(resolve(folder, name)),
      );
  }
}
await writeFile(
  dir + "captures.json",
  JSON.stringify({ issues, report }, null, 2) + "\n",
);
if (inputs.length)
  await sharp({
    create: { width: 1256, height: top, channels: 3, background: "#FAF5EA" },
  })
    .composite(inputs)
    .jpeg({ quality: 92 })
    .toFile(dir + "captures.jpg");
if (issues.length) throw Error(issues.join(", "));
console.log(
  "Validated " +
    outputs.length +
    " generated images and " +
    report.length +
    " native captures.",
);
