import { writeFile } from "node:fs/promises";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const labels = ["Likely incompatible", "Mixed", "Check on Kindle", "Likely readable", "Unverified"];

function amount(sample) {
  if (!sample || sample.blocked) return "—";
  if (sample.chars < 350 && sample.images) return sample.images + " img";
  return sample.chars.toLocaleString("en-US");
}

function entry(site) {
  const count = site.rows.filter(row => row.result !== "Unverified").length;
  const rows = site.rows.map((row, i) => `<tr>
    <td><a href="${escape(row.url)}" rel="noreferrer">Sample ${i + 1}</a></td>
    <td>${amount(row.live)}</td><td>${amount(row.profile)}</td><td>${amount(row.control)}</td>
    <td>${escape(row.reader)}</td><td>${escape(row.note)}${row.limited ? " · Capture limit reached" : ""}</td></tr>`);
  return `<details${site.result === "Likely incompatible" ? " open" : ""}>
    <summary>${escape(site.name)} · Reader ${escape(site.reader)} <small>${count} of ${site.rows.length} checked</small></summary>
    <div><table><thead><tr><th>Chapter</th><th>Live</th><th>Kindle profile</th><th>Control</th><th>Lightpanda</th><th>Browser observation</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table></div></details>`;
}

export function renderReport({ results, profile, end, browser }) {
  const sections = labels.map((label, index) => {
    const group = results.filter(site => site.result === label);
    if (!group.length) return "";
    return `<section class="g${index}"><h2>Browser · ${label} <span>${group.length}</span></h2>${group.map(entry).join("")}</section>`;
  });
  const rows = results.flatMap(site => site.rows);
  const tested = rows.filter(row => row.result !== "Unverified").length;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Paperwhite reader compatibility</title>
<style>
*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;background:#faf9f6;color:#202721;margin:2rem auto;padding:0 1rem;max-width:960px}
h1{font: bold clamp(2rem,5vw,3.2rem)/1.1 Georgia,serif;margin:.4em 0}h2{font-size:1.25em;margin:2em 0 .6em}
h2 span{margin-left:.4em;background:#e5e6e2;padding:.1em .5em;border-radius:.3em}
.g0 h2 span{background:#f5dcce}.g3 h2 span{background:#cce7d9}
p{max-width:78ch}small,footer{color:#4b5750;font-size:.85rem}summary small{float:right;font-weight:400}
details{background:white;border-bottom:1px solid #d3dad4}summary{cursor:pointer;font-weight:600;padding:.75em}
summary:hover{background:#f1f4ef}details div{overflow:auto}table{font-size:.86rem;width:100%;border-collapse:collapse}
th,td{padding:.6em .85em;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
th{background:#f1f4ef}th:last-child,td:last-child{text-align:left;white-space:normal;min-width:12em}
a{color:#10584c}footer{margin:2rem 0}code{font-size:.92em}
</style><main>
<small>12TH GENERATION PAPERWHITE &nbsp; / &nbsp; ${escape(end.slice(0,10))} UTC</small>
<h1>Kindle compatibility</h1>
<strong>${results.length} sites · ${rows.length} sample URLs · ${tested} conclusive browser comparisons</strong>
<p>Lightpanda checks whether the built-in reader can load and paginate a public chapter. Unverified includes blocked or timed-out requests. Not configured means the site excludes text extraction.</p>
<p>Open a site to see visible character counts or loaded reader images. The control replays the same page without restrictions when the Kindle profile fails. A dash indicates no measurement.</p>
<p>Likely readable means at least one sample worked and none showed a browser failure. Unverified samples include blocked requests, timeouts and missing chapter content. Keep those links available.</p>
${sections.join("")}
<footer><b>How to read these results</b>
<p>Chromium ${escape(browser)} replayed public pages offline using profile <code>${escape(profile)}</code>. Scripts with unsupported syntax were skipped and selected missing browser APIs were removed. A failure requires a working control. A listed operator may occur in an unrelated script.</p>
<p>Text checks require at least 350 characters, 80% of the live length and three of five matching passages. Image checks require one large visible reader image. This estimates initial rendering only. The Kindle engine, CSS, device memory, sign-in, scrolling and next-page controls were not tested. The same viewport and browser were used for every URL.</p>
</footer></main></html>`;
}

export async function saveReport(folder, name, report) {
  await writeFile(new URL(name + ".json", folder), JSON.stringify(report, null, 2) + "\n");
  await writeFile(new URL(name + ".html", folder), renderReport(report) + "\n");
}
