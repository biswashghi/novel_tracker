// Runs inside the immutable image. Only registry IDs and verdicts leave it.
import { readFile } from "node:fs/promises";
import { SITES } from "../../src/sites/index.js";
import { checkReaders, pendingReaders, probeChapter } from "./scan.js";

let data = "";
for await (const chunk of process.stdin.setEncoding("utf8")) data += chunk;
const input = JSON.parse(data);
const mode = process.argv[2];
if (mode === "plan") {
  console.log(JSON.stringify(pendingReaders(SITES, input).map(site => site.id)));
} else if (mode === "deploy") {
  const samples = JSON.parse(await readFile(new URL("./samples.json", import.meta.url), "utf8"));
  await checkReaders(pendingReaders(SITES, input), samples, ({ id, enabled, passed, total }) => {
    console.log(`Kindle VPS · ${id} · ${passed}/${total} readable · ${enabled ? "Read requested" : "Read disabled"}`);
  }).catch(error => {
    console.log("Kindle VPS · " + error.message);
    process.exitCode = 1;
  });
} else if (mode === "sample") {
  console.log(await probeChapter(input));
} else {
  throw new Error("Unknown Kindle probe mode");
}
