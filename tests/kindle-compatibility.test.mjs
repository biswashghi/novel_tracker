import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { execFile, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SITES } from "../src/sites/index.js";
import { runInNewContext } from "node:vm";
import { renderReport } from "../scripts/kindle-report.mjs";
import { applyProfile, missing, syntax, restrictHtml, classify, browserResult, readerResult } from "../scripts/kindle-compatibility.mjs";

test("detects unsupported syntax in real code, including unreachable code and modules", () => {
  assert.deepEqual(syntax("if(false) { a?.b ?? c; d ??= 1; e &&= 3; f ||= 4; }"), ["?.", "??", "??=", "&&=", "||="]);
  assert.deepEqual(syntax("export const url = import.meta.url ?? fallback"), ["??"]);
  assert.deepEqual(syntax("class Book { #id = 1; } /* ?. */ const s = '??'; /[??]/;"), []);
  assert.deepEqual(syntax("const x = a?."), ["unparsed"]);
});

test("only removes affected executable inline scripts", () => {
  const head = '<script type="application/json">{"title":"?."}</script><script src="app.js"></script>';
  const tail = "<p>Reading</p><script>load()</script>";
  assert.equal(restrictHtml(head + '<script type="module">x?.y</script><script>a ?? b</script>' + tail,
    source => syntax(source).length > 0), head + '<script type="module"></script><script></script>' + tail);
});

test("runtime restrictions are local to the test browser", () => {
  const result = runInNewContext(`globalThis.window = globalThis; (${applyProfile})(features);
    [typeof Promise.allSettled, typeof ''.replaceAll, typeof WebAssembly, typeof [].at,
      typeof Promise.resolve, typeof [].flat].join(' ')`, { features: missing });
  assert.equal(result, "undefined undefined undefined undefined function function");
  assert.equal(typeof Promise.allSettled, "function");
});

const live = { chars: 1000 };
const good = { chars: 850, matches: 4 };
const bad = { chars: 0 };
const failure = { live, profile: bad, control: good, rejected: 1, runtime: [] };
const pass = { ...failure, profile: good };
const blocked = { reason: "HTTP 403" };
const unsure = { ...failure, rejected: 0 };

for (const [name, row, expected] of [
  ["syntax loss and a known good control", failure, "Likely incompatible"],
  ["runtime API loss", { ...unsure, runtime: ["replaceAll"] }, "Likely incompatible"],
  ["unexplained loss", unsure, "Check on Kindle"],
  ["blocked live request", blocked, "Unverified"],
  ["navigation timeout", { reason: "Navigation timeout" }, "Unverified"],
  ["blocked replay", { ...failure, profile: { blocked: "Challenge" } }, "Unverified"],
  ["failed control", { ...failure, control: bad }, "Unverified"],
  ["short live page", { ...failure, live: { chars: 80 } }, "Unverified"],
  ["unrelated text", { live, profile: { chars: 1500, matches: 0 } }, "Unverified"],
  ["below 80 percent", { live, profile: { chars: 799, matches: 3 } }, "Unverified"],
  ["too few matching passages", { live, profile: { chars: 800, matches: 2 } }, "Unverified"],
  ["exact text threshold", { live, profile: { chars: 800, matches: 3 } }, "Likely readable"],
  ["broken auxiliary script", pass, "Likely readable"],
  ["image reader", { live: { images: 4 }, profile: { images: 1 } }, "Likely readable"]
]) {
  test("Paperwhite replay — " + name, () => {
    const sample = { operators: [], runtime: [], ...row };
    const { result, note } = classify(sample);
    assert.equal(result, expected);
    assert.ok(note.length);
  });
}

test("site estimates distinguish conflicting samples from inconclusive visits", () => {
  for (const [rows, expected] of [
    [[], "Unverified"], [[blocked], "Unverified"], [[pass, blocked], "Likely readable"],
    [[pass, failure], "Mixed"], [[pass, unsure], "Mixed"], [[failure], "Likely incompatible"],
    [[unsure, blocked], "Check on Kindle"]
  ]) assert.equal(browserResult(rows.map(row => classify({ operators: [], ...row }))), expected, expected);
});


for (const [samples, expected] of [
  [["Readable", "Unverified"], "Mixed"], [["Readable", "Readable"], "Readable"],
  [["Unverified", "Ineligible URL"], "Unverified"], [["Not configured"], "Not configured"]
]) {
  test("reader coverage for " + samples.join(" and "), () => {
    assert.equal(readerResult(samples.map(reader => ({ reader }))), expected);
  });
}

test("report distinguishes partial coverage and escapes site and sample labels", () => {
  const rows = [
    { url: "https://example.org/?a=1&b=2", result: "Likely readable", reader: "Unverified", note: "matched", live, profile: good },
    { url: "https://example.org/2", result: "Unverified", reader: "Readable", note: "HTTP 403" }
  ];
  const html = renderReport({
    profile: "K1", browser: "test", end: "2026-01-01", results: [{ name: "A < B", rows, reader: readerResult(rows), result: "Likely readable" }]
  });
  assert.match(html, /A &lt; B/);
  assert.match(html, /a=1&amp;b=2/);
  assert.match(html, /1 of 2 checked/);
  assert.match(html, /Browser · Likely readable/);
  assert.match(html, /Reader Mixed/);
  assert.match(html, /<td>Readable<\/td><td>HTTP 403/);
});

test("the registry command fails closed without its base and emits only new IDs as JSON", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kindle-sites-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "scripts/new-kindle-sites.mjs");
  await mkdir(join(root, "scripts"));
  await copyFile(new URL("../scripts/new-kindle-sites.mjs", import.meta.url), file);
  async function registry(dir, sites) {
    const folder = join(root, dir, "src/sites");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "index.js"), "export const SITES = " + JSON.stringify(sites.map(({ id, hosts }) => ({ id, hosts }))));
  }
  const run = (artifacts = []) => spawnSync(process.execPath, [file], {
    encoding: "utf8", env: { ...process.env, COMPLETED_REPORTS: artifacts.join("\n") }
  });
  const [a, b, c] = SITES;
  await registry(".", [a]);
  const missingBase = run();
  assert.notEqual(missingBase.status, 0);
  assert.equal(missingBase.stdout, "");
  for (const [name, previous, current, expected, artifacts] of [
    ["unchanged", SITES, SITES, []],
    ["edit and reorder", [a, b], [{ ...b, hosts: ["other.test"] }, a], []],
    ["removal", [a, b], [a], []],
    ["several additions", [a], [b, c, a, b], [b.id, c.id]],
    ["one addition", SITES.slice(1), SITES, [a.id]],
    ["failed scan retry", [a], [a, b, c], [c.id], ["kindle-" + b.id, "another-artifact"]],
    ["successful rerun", [a], [a, b], [], ["kindle-" + b.id]]
  ]) {
    await registry("build/previous", previous);
    await registry(".", current);
    const result = run(artifacts);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected, name);
  }
});

// Run on the same hosted Linux image as the first-registration job. The
// production scanner never receives public fixture URLs in this test.
const hosted = process.env.GITHUB_ACTIONS === "true" && process.platform === "linux";
test("sandboxed Chrome produces a Kindle report for a local reader", {
  skip: !hosted && !process.env.KINDLE_SCAN_SMOKE, timeout: 60000
}, async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== "/chapter") return res.writeHead(403, { "Content-Type": "text/html" }).end("<h1>Forbidden</h1>");
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<article>" + "A synthetic reader paragraph. ".repeat(40) + "</article>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  // A temporary registry keeps the test out of the real manifest. Place it
  // under the project so the scanner resolves the installed dependencies.
  await mkdir("build", { recursive: true });
  const root = await mkdtemp("build/kindle-reader-");
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "server/kindle", "src/sites", "tests/sites/local"]) await mkdir(join(root, dir), { recursive: true });
  for (const file of ["scan-kindle.mjs", "kindle-compatibility.mjs", "kindle-report.mjs", "kindle-reader-scan.mjs"]) {
    await copyFile(new URL("../scripts/" + file, import.meta.url), join(root, "scripts", file));
  }
  for (const file of ["package.json", "server/kindle/parser.js"]) await copyFile(file, join(root, file));
  await writeFile(join(root, "src/sites/index.js"), `
    export const SITES = [{ id: "local", name: "Local reader", kindleReader: false }];
    export const siteForUrl = url => new URL(url).origin === "${origin}" ? SITES[0] : null;
    export const siteParserFiles = () => ["parser.js"];`);
  await writeFile(join(root, "src/parser.js"),
    'window.NovelTrackerPageMetadata = { readerRoot: doc => doc.querySelector("article") };');
  const novels = ["/chapter", "/blocked"].map((path) => ({ url: origin + path }));
  await writeFile(join(root, "tests/sites/local/live.js"), "export default " + JSON.stringify([{ site: "local", novels }]));
  await promisify(execFile)("npm", ["run", "scan:kindle", "--", "local"], {
    cwd: root, timeout: 50000, env: { ...process.env, GITHUB_ACTIONS: "true" }
  });
  const report = join(root, "build/kindle-compatibility/subset");
  const { results } = JSON.parse(await readFile(report + ".json", "utf8"));
  assert.deepEqual(results.map((site) => site.id), ["local"]);
  assert.equal(results[0].reader, "Not configured");
  assert.deepEqual(results[0].rows.map((row) => row.result), ["Likely readable", "Unverified"]);
  assert.match(await readFile(report + ".html", "utf8"), /HTTP 403/);
});
