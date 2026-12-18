import { SITES } from "../src/sites/index.js";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";

// Report only the final attempt. A retry that passes is one verified sample.
export function summarize(tests, previous = {}, now = Date.now()) {
  const rows = {};
  for (const test of tests) {
    const name = test.parent.title;
    const row = rows[name] ||= { passed: 0, skipped: 0, failed: 0, scoped: 0, covers: 0, fallback: 0, excluded: 0, reasons: [] };
    const result = test.results.at(-1);
    if (result?.status === "passed") {
      row.passed++;
      const lookup = test.annotations.find((item) => item.type === "home-cover");
      if (lookup) row.homeCover = lookup.description === "found" ? "Found" : "Missing";
      const scope = test.annotations.find((item) => item.type === "reader")?.description;
      if (scope !== "excluded" && test.annotations.some((item) => item.type === "cover" && item.description === "found")) row.covers++;
      if (scope === "excluded") row.excluded++;
      if (scope === "chapter") row.scoped++;
      if (scope === "document") row.fallback++;
    }
    else if (result?.status === "skipped") {
      row.skipped++;
      const detail = test.annotations.find((item) => item.type === "skip")?.description || "";
      // Don't echo arbitrary page titles, URLs or navigation errors into Markdown.
      const reason = detail.match(/HTTP \d{3}|bot challenge|locked preview|navigation failed|blocked|network|http\b/i)?.[0] || "unavailable";
      if (!row.reasons.includes(reason)) row.reasons.push(reason);
    } else row.failed++;
  }
  for (const [name, row] of Object.entries(rows)) {
    const prior = previous[name];
    row.misses = row.passed ? 0 : (Number(prior?.misses) || 0) + 1;
    row.lastSuccess = row.passed ? now : Number(prior?.lastSuccess) || null;
    row.stale = row.lastSuccess ? now - row.lastSuccess >= 7 * 86400000 : row.misses >= 7;
  }
  return rows;
}

export default class SiteReport {
  onBegin(_config, suite) {
    this.suite = suite;
  }

  async onEnd() {
    const previous = await readFile("build/previous/site-health.json", "utf8").then(JSON.parse).catch(() => ({}));
    const rows = summarize(this.suite.allTests(), previous);
    await mkdir("build", { recursive: true });
    await writeFile("build/site-health.json", JSON.stringify(rows, null, 2));
    const lines = ["## Live site checks", "", "| Site | Pass | Fail | Skip | Reason | Last pass (UTC) | Runs without pass |", "|---|---:|---:|---:|---|---|---:|"];
    for (const [name, row] of Object.entries(rows)) {
      const date = row.lastSuccess ? new Date(row.lastSuccess).toISOString().slice(0, 10) : "Unknown";
      lines.push(`| ${name} | ${row.passed} | ${row.failed} | ${row.skipped} | ${row.reasons.join(", ")} | ${date} | ${row.misses} |`);
      if (row.stale) console.warn(`::warning::${name} has no recent successful sample. Review the public fixture and runner access.`);
    }
    lines.push("", "## Reader scope and background policies", "",
      "Chapter and fallback counts cover passing page samples only. Covers count chapter pages with an image URL, without downloading the image. Home lookup tests a separate public book page. Unverified means no result was available. Source support requires deployment opt-in.", "",
      "| Site | Chapter | Full page | Excluded | Covers found | Home lookup | Minimum interval | Site spacing | Source status |", "|---|---:|---:|---:|---|---|---|---|---|");
    for (const { name, backend, homeCover } of SITES) {
      const layouts = Object.entries(rows).filter(([key]) => key === name || key.startsWith(name + " (") && !key.endsWith("(source)") && !key.endsWith("(cover)"));
      const count = (field) => layouts.reduce((sum, [, row]) => sum + row[field], 0);
      const lookup = rows[name + " (cover)"];
      const home = homeCover ? lookup?.homeCover || (lookup?.failed ? "Failed" : "Unverified") : "No";
      const checked = count("scoped") + count("fallback");
      const covers = checked ? count("covers") + "/" + checked : "—";
      const interval = backend.enabled ? backend.minimumMinutes + " min" : "—";
      const spacing = backend.enabled ? backend.spacingSeconds + " s" : "—";
      const sample = rows[name + " (source)"];
      const status = backend.reason || (sample?.passed ? "Verified" : sample?.failed ? "Failed" : "Unverified");
      lines.push(`| ${name} | ${count("scoped")} | ${count("fallback")} | ${count("excluded")} | ${covers} | ${home} | ${interval} | ${spacing} | ${status} |`);
    }
    await writeFile("build/site-health.md", lines.join("\n") + "\n");
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  }
}
