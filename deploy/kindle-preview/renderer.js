import { createServer } from "node:http";
import { createChapterRenderer } from "../../server/kindle/chromium.js";
import { chapterUrl, hasProse } from "../../server/kindle/chapter.js";

const render = await createChapterRenderer({ server: "http://egress:3128" });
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
    const data = await render(url);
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
