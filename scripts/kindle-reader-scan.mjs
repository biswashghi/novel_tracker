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

  // The image contains the same probe used by the VPS deployment check.
  async function probe(novel) {
    const job = compose("exec", "-T", "renderer", "node", "server/kindle/probe.js", "sample");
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
