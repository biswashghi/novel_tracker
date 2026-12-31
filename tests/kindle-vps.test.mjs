import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { checkReaders, pendingReaders } from "../server/kindle/scan.js";

test("VPS comparison includes additions and activations across releases, skipping unrelated changes", () => {
  const previous = [["active", true], ["pending", false], ["excluded", null], ["removed", true],
    ["disable", true], ["promote", false]];
  const sites = [
    { id: "pending", kindleReader: { enabled: false } },
    { id: "active", kindleReader: { enabled: true, paragraphs: ".changed" } },
    { id: "disable", kindleReader: { enabled: false } },
    { id: "promote", kindleReader: { enabled: true } },
    { id: "excluded", kindleReader: { enabled: false } },
    { id: "fresh", kindleReader: { enabled: true } },
    { id: "unverified", kindleReader: { enabled: false } },
    { id: "never", kindleReader: false }
  ];
  assert.deepEqual(pendingReaders(sites, previous).map(s => s.id), ["promote", "excluded", "fresh", "unverified"]);
  assert.deepEqual(pendingReaders(sites, "first-install"), sites.slice(0, -1));
  for (const bad of [[], [["active", "false"]], [["active", false], ["active", true]]]) {
    assert.throws(() => pendingReaders(sites, bad), /Invalid previous/);
  }
});

const samples = JSON.parse(execFileSync(process.execPath, ["scripts/kindle-samples.mjs"], { encoding: "utf8" }));
const readable = { paragraphs: Array(3).fill("An ordinary chapter paragraph. ".repeat(6)), label: "Chapter 1" };

test("the deployed sample set strips queries, preserves post selection and excludes opt-outs", () => {
  assert.ok(samples.archiveofourown.every(({ url }) => !url.includes("?")));
  assert.match(samples.spacebattles[0].url, /#post-\d+$/);
  assert.equal(samples.wtrlab, undefined);
});

test("one failed extraction among readable samples vetoes activation, even after a success", async () => {
  const [first, second] = samples.readnovelfull;
  const site = { id: "readnovelfull", kindleReader: { enabled: true } };
  const reports = [];
  const render = async url => url === first.url ? readable :
    { ...readable, paragraphs: ["Verify you are human", ...readable.paragraphs] };
  await assert.rejects(checkReaders([site], { readnovelfull: [first, second] }, row => reports.push(row), render),
    /Cannot enable Read for readnovelfull/);
  assert.deepEqual(reports, [{ id: "readnovelfull", enabled: true, passed: 1, total: 2 }]);
});

test("a timeout on a scan-only site is reported without blocking a working reader", async () => {
  const inputs = { novelfull: [samples.novelfull[0]], spacebattles: [samples.spacebattles[0]] };
  const sites = [
    { id: "novelfull", kindleReader: { enabled: false } },
    { id: "spacebattles", kindleReader: { enabled: true } }
  ];
  const reports = [];
  await checkReaders(sites, inputs, row => reports.push(row), async url => {
    if (url === inputs.novelfull[0].url) throw new Error("Timeout");
    return readable;
  });
  assert.deepEqual(reports.map(row => [row.id, row.passed]), [["novelfull", 0], ["spacebattles", 1]]);
});

test("no reader can be validated with zero samples or samples from another site", async () => {
  const site = { id: "spacebattles", kindleReader: { enabled: true } };
  await assert.rejects(checkReaders([site], {}), /Missing Kindle samples/);
  await assert.rejects(checkReaders([site], { spacebattles: samples.novelfull }), /Unexpected Kindle sample/);
  await assert.rejects(checkReaders([site], { spacebattles: [{ url: "" }] }, () => {}, async () => readable),
    /Cannot enable Read for spacebattles/);
});
