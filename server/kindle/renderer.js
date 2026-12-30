import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chapterUrl, hasProse } from "./chapter.js";

const extract = fileURLToPath(new URL("./extract.js", import.meta.url));
function run(chapter = "") {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [extract], {
      env: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://egress:3128", NO_PROXY: "127.0.0.1" },
      maxBuffer: 1500000, timeout: 26000, killSignal: "SIGKILL"
    }, (error, output) => {
      // A killed controller may leave its browser behind. Restart this
      // isolated container before accepting another request on the same port.
      if (error?.signal) process.exit(1);
      if (error) reject(error);
      else resolve(output);
    });
    child.stdin.on("error", reject);
    child.stdin.end(chapter);
  });
}

await run();
if (process.argv.includes("--check")) process.exit(0);
let busy = false;
const app = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/ready") return res.writeHead(200).end();
  if (req.method !== "POST" || req.url !== "/render" || req.headers["content-type"] !== "application/json" ||
      !(Number(req.headers["content-length"]) <= 4096)) return res.writeHead(400).end();
  if (busy) return res.writeHead(429).end();
  busy = true;
  try {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const { url } = JSON.parse(body);
    if (typeof url !== "string" || !url || chapterUrl(url) !== url) return res.writeHead(400).end();
    const data = JSON.parse(await run(url));
    if (!hasProse(data?.paragraphs)) return res.writeHead(422).end();
    const bytes = Buffer.from(JSON.stringify(data));
    if (bytes.length > 1500000) return res.writeHead(413).end();
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": bytes.length }).end(bytes);
  } catch {
    res.writeHead(503).end();
  } finally {
    busy = false;
  }
});
app.requestTimeout = 5000;
app.listen(3090, "0.0.0.0");
