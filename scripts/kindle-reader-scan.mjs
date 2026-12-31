import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);

// A unique project and image keep concurrent scans independent from each
// other and from any running installation. The renderer accepts one job.
export async function withReaderScan(sites, scan) {
  if (!sites.some(site => site.kindleReader)) return scan();
  const project = "kindle-scan-" + randomUUID();
  const image = project + ":local";
  const env = { ...process.env, NOVEL_API_IMAGE: image };
  const compose = (...args) => run("docker", [
    "compose", "-p", project, "-f", "compose.kindle-scan.yml", ...args
  ], { env, timeout: 90000 });

  // Send only this fixed module as code. Public fixture data goes over
  // stdin, and no checkout or host directory is mounted in the container.
  const script = await readFile(new URL("./kindle-probe.mjs", import.meta.url), "utf8");
  async function probe(novel) {
    const job = compose("exec", "-T", "-w", "/app/scripts", "renderer", "node", "--input-type=module", "-e", script);
    job.child.stdin.on("error", () => {}); // execFile reports container failures
    job.child.stdin.end(JSON.stringify({ url: novel.url, label: novel.lastReadChapterLabel }));
    const { stdout } = await job;
    return stdout.trim();
  }

  await run("docker", ["build", "-q", "-t", image, "-f", "server/Dockerfile", "."], { timeout: 360000 });
  try {
    await compose("up", "--wait", "--pull", "never");
    await scan(probe);
  } finally {
    await compose("down", "--timeout", "3");
    await run("docker", ["image", "rm", image]);
  }
}
