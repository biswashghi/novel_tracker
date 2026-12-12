import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";
import { iconPng } from "../scripts/brand.mjs";

test("toolbar and library icons match the manifest and keep transparent corners", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../src/manifest.json", import.meta.url), "utf8"),
  );
  for (const [key, path] of Object.entries(manifest.icons)) {
    const size = Number(key);
    const actual = await readFile(new URL("../src/" + path, import.meta.url));
    const raw = (image) => sharp(image).ensureAlpha().raw().toBuffer();
    const pixels = await raw(actual);
    assert.equal(pixels.length, size * size * 4);
    assert.equal(pixels[3], 0);
    // libvips rasterization can differ by platform. Compare the average
    // channel error so an old silhouette or palette fails the check.
    const expected = await raw(await iconPng(size));
    const difference = pixels.reduce(
      (sum, value, i) => sum + Math.abs(value - expected[i]),
      0,
    );
    assert.ok(
      difference / pixels.length < 2,
      "Regenerate " + path + " with npm run icons",
    );
  }
});

test("the Apple master has no alpha channel or baked-in rounded corners", async () => {
  const image = sharp(await iconPng(1024, true));
  const { width, height, hasAlpha } = await image.metadata();
  assert.deepEqual([width, height, hasAlpha], [1024, 1024, false]);
  const [r, g, b] = await image
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer();
  assert.ok(b > r && g > r);
});

test("Duo capture profiles keep native screens separate and exercise both rotations", async () => {
  const { duoProfiles } = await import("../scripts/duo-layouts.mjs");
  const native = duoProfiles();
  assert.deepEqual(
    native.map(({ folder, size }) => [folder, size]),
    [
      ["duo-outer", "1398x2034"],
      ["duo-inner", "2853x2007"],
    ],
  );
  assert.equal(new Set(native.map((device) => device.screen)).size, 2);
  const previews = duoProfiles(true);
  assert.deepEqual(
    previews.map(({ size }) => size),
    ["1398x2034", "2034x1398", "2853x2007", "2007x2853"],
  );
  for (const { viewport, size, browser } of previews) {
    assert.ok(browser);
    assert.equal(viewport.width * 3 + "x" + viewport.height * 3, size);
  }
});
