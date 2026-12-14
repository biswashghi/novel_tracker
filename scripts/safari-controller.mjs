import { readFileSync } from "node:fs";
import { SITES } from "../src/sites/index.js";

const controller = readFileSync(new URL("../safari-native/SafariAppViewController.swift", import.meta.url), "utf8");
const names = SITES.map((site) => site.name);
process.stdout.write(controller.replace("[] /* SITE_NAMES */", () => JSON.stringify(names)));
