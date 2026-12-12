import { mkdir, writeFile } from "node:fs/promises";
import { iconPng } from "./brand.mjs";

import { pathToFileURL } from "node:url";
const dir = process.argv[2] ? pathToFileURL(process.argv[2] + "/") : new URL("../src/icons/", import.meta.url);
await mkdir(dir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await writeFile(new URL(`icon-${size}.png`, dir), await iconPng(size));
}
