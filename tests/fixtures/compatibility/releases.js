import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("../../../", import.meta.url);
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

export function releaseWindow(tags) {
  const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  return [...new Set(tags)].filter(tag => stable.test(tag))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true })).slice(0, 3);
}

export function matrix(tags) {
  const releases = releaseWindow(tags);
  if (!releases.length) throw new Error("No stable release tags found. Fetch full history and tags.");
  return [
    ["current", "current"],
    ...releases.map(tag => [tag, "current"]),
    ["current", releases[0]]
  ];
}

export function releaseMatrix(base, run = git) {
  if (run("rev-parse", "--is-shallow-repository") !== "false") {
    throw new Error("Sync compatibility requires full Git history and release tags.");
  }
  const tags = run("tag", "--merged", base, "--list", "v*").split("\n");
  const pairs = matrix(tags);
  if (pairs.length < 5) throw new Error("Expected three published releases. Fetch all tags.");
  return pairs;
}

// Extract once per tag. Never change the developer's checkout or run scripts
// from a release. Only the tagged client and server modules are imported.
export function releaseSources(after) {
  const sources = new Map([["current", root]]);
  const dirs = [];
  after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  return tag => {
    if (sources.has(tag)) return sources.get(tag);
    if (!releaseWindow([tag]).length) throw new Error("Invalid release tag: " + tag);
    const commit = git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}");
    const dir = mkdtempSync(join(tmpdir(), "novel-sync-"));
    dirs.push(dir);
    const input = execFileSync("git", ["archive", commit, "package.json", "src", "server"],
      { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input });
    const url = pathToFileURL(dir + "/");
    const { version } = JSON.parse(readFileSync(new URL("package.json", url)));
    if ("v" + version !== tag) throw new Error(tag + " contains package version " + version);
    sources.set(tag, url);
    return url;
  };
}
