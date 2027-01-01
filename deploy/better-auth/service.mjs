import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import pg from "pg";
import { readConfiguration } from "../../server/sync-configuration.mjs";
import { HANDOFF } from "../../src/lib/sync-protocol.js";
import { issuer } from "../../server/handoff-policy.mjs";
import { interactiveLogin, loginRoute } from "./login.mjs";
import { socialProviders, checkProviders } from "./providers.mjs";
import { initializeIssuer } from "./runtime.mjs";
import { extensionHandoff } from "./handoff.mjs";

const secret = name => readFileSync("/run/secrets/" + name, "utf8").trim();
const config = readConfiguration("issuer");
const connect = max => new pg.Pool({
  host: "nt-ba-db", database: "better_auth", user: "ba_runtime", password: secret("runtime"),
  options: "-c search_path=ba", max, connectionTimeoutMillis: 3000, statement_timeout: HANDOFF.requestMs
});
const db = connect(5), locks = connect(3);
for (const pool of [db, locks]) pool.on("error", () => console.error("Issuer connection unavailable"));
const key = secret("auth");
const auth = await initializeIssuer(db, key, config.interactive ? socialProviders() : {});
const context = await auth.$context;
if (config.interactive) await checkProviders(context, issuer);
const login = config.interactive && interactiveLogin({ db, config, providers: context.socialProviders, secret: key });
const route = await extensionHandoff(auth, db, config, login, locks);
// Only expose public metadata, checked form handlers and provider callbacks.
// Session creation and OAuth calls stay in-process.
const metadata = new Set(["/ok", "/jwks", "/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]);
async function publicDocument(path) {
  const response = await auth.handler(new Request(issuer + path));
  if (!response.ok) throw Error("Metadata unavailable");
  const body = await response.json();
  if (path === "/jwks" && (!body.keys?.length || body.keys.some(k => k.d || k.k || k.p || k.q))) {
    throw Error("Invalid public keys");
  }
  if (path.startsWith("/.well-known/") && (body.issuer !== issuer || body.jwks_uri !== issuer + "/jwks")) {
    throw Error("Invalid issuer");
  }
  return JSON.stringify(body);
}
for (const path of metadata) await publicDocument(path);
const server = createServer({ requestTimeout: 10000, headersTimeout: HANDOFF.requestMs }, async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store",
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  try {
    if (await loginRoute(login, req, res)) return;
    if (await route(req, reply)) return;
    if (["GET", "HEAD"].includes(req.method) && req.url.startsWith(HANDOFF.path + "/")) {
      const path = req.url.slice(HANDOFF.path.length);
      if (path === "/health" || path === "/") {
        await db.query("SELECT 1 FROM ba.jwks LIMIT 1");
        return reply(200, JSON.stringify({ ok: true, service: "Better Auth", mode: "parallel",
          signInEnabled: config.interactive && config.enrollment, syncMode: config.operation, syncRevision: config.revision }));
      }
      if (metadata.has(path)) return reply(200, await publicDocument(path));
    }
    reply(404, '{"error":"unavailable"}');
  } catch {
    reply(503, '{"error":"unavailable"}');
  }
});
server.listen(8081, "0.0.0.0");
