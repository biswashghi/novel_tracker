import { createLocalJWKSet } from "jose";
import { appleRevoker } from "../../../server/sync-retirement.js";
import { startServer } from "../../../server/index.js";
import { configuration } from "../../../server/sync-configuration.mjs";
const { manifest, signer, jwks } = JSON.parse(process.env.TESTCFG);
// The directory lab starts an API with no Keycloak configuration. Keep all
// signed issuer requests and public chapter fixtures inside the disposable lab.
if (manifest.directory) {
  const send = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (url === "http://renderer:3090/render") {
      const body = JSON.stringify({ label: "Chapter 1", paragraphs: ["A Kindle chapter", "Reading on paper. ".repeat(65), "The end."] });
      return new Response(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
    }
    const target = new URL(url);
    if (target.origin !== "https://api.novel.bghimire.com" || !target.pathname.startsWith("/better-auth/")) {
      throw Error("Unexpected directory lab destination");
    }
    return send("http://127.0.0.1:18894" + target.pathname, init);
  };
}
await startServer({
  host: "127.0.0.1", rollout: configuration(manifest, signer), keys: createLocalJWKSet(jwks),
  // Exercise retirement separately with a loopback-only transport.
  revokeApple: (config, version) => appleRevoker(config, version,
    (url, init) => fetch("http://127.0.0.1:18894" + new URL(url).pathname, init)),
  retirementWorker: async () => {},
  onSyncWrite: () => process.send({ event: "verified-write" })
});
