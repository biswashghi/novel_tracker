import { SITES } from "../src/sites/index.js";
// A missing base must fail the job. It must never trigger a full scan.
import { SITES as previous } from "../build/previous/src/sites/index.js";

// Editing or reordering an existing adapter does not warrant a visit.
const registered = new Set(previous.map((site) => site.id));
const current = new Set(SITES.map((site) => site.id));
// Only successfully uploaded reports from this exact push count on a rerun.
const reports = new Set((process.env.COMPLETED_REPORTS || "").split("\n"));
const pending = [...current].filter((id) => !registered.has(id) && !reports.has("kindle-" + id));
console.log(JSON.stringify(pending));
