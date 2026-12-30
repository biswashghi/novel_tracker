// Standalone Kindle routes for a trial alongside the unchanged sync API.
// No migrations, catalog jobs or identity admin credentials.
import Fastify from "fastify";
import { createRemoteJWKSet } from "jose";
import pg from "pg";
import { catalogConfig } from "../../server/chapter-catalog.js";
import { registerKindle } from "../../server/kindle/index.js";

const app = Fastify({ logger: false });
const issuer = process.env.KEYCLOAK_ISSUER;
const jwks = createRemoteJWKSet(new URL(issuer + "/protocol/openid-connect/certs"));
const database = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 });
database.on("error", () => app.log.warn("Database connection lost"));
const worker = "http://renderer:3090";

async function renderChapter(url) {
  const res = await fetch(worker + "/render", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ url })
  });
  if (!res.ok || !(Number(res.headers.get("content-length")) <= 1500000)) return null;
  return res.json();
}

app.get("/ready", async (_request, reply) => {
  await database.query("SELECT 1");
  const response = await fetch(worker + "/ready", { signal: AbortSignal.timeout(3000) });
  return reply.code(response.ok ? 200 : 503).send({ ok: response.ok });
});
app.addHook("onSend", async (_request, reply, payload) => {
  reply.header("X-Kindle-Reader", "whole-chapter");
  return payload;
});
app.register(registerKindle, { database, sites: catalogConfig(process.env).sites, issuer, jwks, renderChapter });
await app.listen({ host: "0.0.0.0", port: 3000 });
