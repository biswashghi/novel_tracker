// Prints the extension's library icon as a standalone SVG for the Safari app.
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../src/popup.html", import.meta.url), "utf8");
const symbol = /<symbol id="i-library" viewBox="([^"]+)">([\s\S]*?)<\/symbol>/.exec(page);
if (!symbol) throw new Error("src/popup.html has no i-library icon");
const [, viewBox, shapes] = symbol;
console.log(`<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="${viewBox}">${shapes.replaceAll("currentColor", "#000")}</svg>`);
