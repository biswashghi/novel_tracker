// Generate each asset at its actual pixel size after Xcode creates the catalogs.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { iconPng } from "./brand.mjs";

const shared = join(process.argv[2], "Shared (App)");
const catalog = join(shared, "Assets.xcassets");
const icons = join(catalog, "AppIcon.appiconset");
const contents = JSON.parse(
  await readFile(join(icons, "Contents.json"), "utf8"),
);
const seen = new Set();
for (const slot of contents.images) {
  if (!slot.filename || seen.has(slot.filename)) continue;
  const pixels =
    Number.parseFloat(slot.size) * Number.parseInt(slot.scale || "1", 10);
  if (!Number.isInteger(pixels) || pixels < 1)
    throw Error(`Invalid icon size for ${slot.filename}`);
  await writeFile(
    join(icons, slot.filename),
    await iconPng(pixels, slot.idiom !== "mac"),
  );
  seen.add(slot.filename);
}
if (!seen.size) throw Error("No Apple app icons generated");
const large = join(catalog, "LargeIcon.imageset");
const index = join(large, "Contents.json");
const hero = JSON.parse(await readFile(index, "utf8"));
for (const slot of hero.images) {
  const size = 128 * Number.parseInt(slot.scale, 10);
  slot.filename = `icon-${size}.png`;
  await writeFile(join(large, slot.filename), await iconPng(size));
}
await writeFile(index, JSON.stringify(hero, null, 2) + "\n");
await writeFile(join(shared, "Resources", "Icon.png"), await iconPng(384));
