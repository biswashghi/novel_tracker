import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

// Chromium derives the ID of an unpacked extension from its absolute path.
const directory = process.env.NOVEL_EXTENSION_DIR || fileURLToPath(new URL("../dist", import.meta.url));
export const unpackedId = createHash("sha256").update(directory).digest("hex")
  .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
