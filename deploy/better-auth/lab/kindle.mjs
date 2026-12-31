import { createServer } from "node:https";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, unlinkSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit } from "@playwright/test";
import assert from "node:assert/strict";
import { apiClientHeaders } from "../../../src/lib/api-version.js";
import { createLocalMutation, createSyncState } from "../../../src/lib/sync-core.js";
import { origin } from "../../../server/handoff-policy.mjs";

const api = "http://127.0.0.1:18896";
const chapter = "https://borntobenovel.com/novel/demo/chapters/ch-";

// Mirror the same-origin production routes on loopback, with real HTTPS
// cookies and browser redirects. Only the provider consent step is simulated.
async function gateway(provider) {
  const file = process.env.BA_SECRET_DIR + "/loopback";
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", file, "-out", file + ".crt"], { stdio: "ignore" });
  const key = readFileSync(file), cert = readFileSync(file + ".crt");
  unlinkSync(file);
  unlinkSync(file + ".crt");
  const server = createServer({ key, cert }, async (req, res) => {
    try {
      if (req.url.startsWith("/better-auth/authorize?")) {
        const callback = new URL(await provider.authorize(origin + req.url));
        assert.equal(callback.origin + callback.pathname, origin + "/kindle/callback");
        res.writeHead(303, { location: callback.pathname + callback.search });
        return res.end();
      }
      if (!req.url.startsWith("/kindle")) return res.writeHead(404).end();
      let data = "";
      for await (const part of req) data += part;
      const { cookie, "content-type": type, origin: from } = req.headers;
      const response = await fetch(api + req.url, {
        redirect: "manual", method: req.method, body: data || undefined,
        headers: { ...(cookie && { cookie }), ...(type && { "content-type": type }),
          ...(from && { origin: from === address ? origin : from }) }
      });
      const headers = Object.fromEntries(response.headers);
      if (headers.location?.startsWith(origin + "/")) headers.location = headers.location.slice(origin.length);
      if (headers.location) assert.match(headers.location, /^\/(kindle|better-auth)/);
      if (response.status >= 400) console.log("Kindle route", req.url.split("?")[0], response.status,
        { hasCookie: Boolean(cookie), sameOrigin: from === address, hasCSRF: new URLSearchParams(data).has("csrf") });
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(502).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = "https://127.0.0.1:" + server.address().port;
  return { home: address + "/kindle", close: () => server.close() };
}

async function device(browser) {
  const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true,
    viewport: { width: 600, height: 800 } });
  page.setDefaultTimeout(6000);
  return page;
}

export async function exerciseKindle({ settings, signer, jwks, entry, provider, tokens, info }) {
  const password = readFileSync(process.env.BA_SECRET_DIR + "/admin", "utf8").trim();
  const child = spawn(process.execPath, ["api.mjs"], {
    cwd: new URL(".", import.meta.url), stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { PATH: process.env.PATH, PORT: new URL(api).port, KINDLE_READER_ENABLED: "1",
      TESTCFG: JSON.stringify({ manifest: settings, signer, jwks }),
      DATABASE_URL: "postgres://postgres:" + password + "@127.0.0.1:18892/postgres" }
  });
  let browser, proxy;
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      assert.equal(child.exitCode, null);
      if (await fetch(api + "/ready").then(r => r.ok).catch(() => false)) break;
      await delay(100);
    }
    const headers = { ...apiClientHeaders(info), authorization: "Bearer " + tokens.access_token };
    const title = "Kindle " + entry.upstream;
    const mutation = createLocalMutation(createSyncState(), {
      novelId: "demo", type: "novel.create", generation: 1,
      payload: { title, status: "active", novelHomeUrl: "https://borntobenovel.com/novel/demo",
        event: { id: "first", url: chapter + "1", label: "Chapter 1", at: new Date().toISOString() } }
    });
    const seed = await fetch(api + "/v1/sync/mutations", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ mutations: [mutation] })
    });
    assert.equal(seed.status, 200);
    const original = await seed.json();
    assert.deepEqual(original.rejectedMutations, []);
    const pull = async () => {
      const reply = await fetch(api + "/v1/sync?cursor=0", { headers });
      assert.equal(reply.status, 200);
      return reply.json();
    };
    const before = await pull();
    assert.equal(before.mutations.length, 1);
    browser = await (entry.provider === "apple" ? webkit : chromium).launch();
    proxy = await gateway(provider);
    const { home } = proxy;
    const kindle = await device(browser);
    const phone = await device(browser);
    const click = (page, name) => page.getByRole("button", { name, exact: true }).click();
    await kindle.goto(home);
    await kindle.getByLabel("Remember this Kindle").check();
    await click(kindle, "Sign in with phone");
    const code = await kindle.locator(".code").innerText();
    await phone.goto(home + "/connect?user_code=" + code);
    await click(phone, entry.provider === "apple" ? "Sign in with Apple" : "Sign in with Google");
    assert.equal(await phone.locator(".code").innerText(), code);
    assert.ok((await phone.locator("main").innerText()).includes(entry.email));
    await click(kindle, "Open my library");
    assert.match(await kindle.locator("main").innerText(), /Waiting for approval/);
    await click(phone, "Approve Kindle");
    await click(kindle, "Open my library");
    await kindle.getByText(title, { exact: true }).first().waitFor();
    await click(kindle, "Read");
    assert.match(await kindle.locator("main").innerText(), /A Kindle chapter/);
    assert.deepEqual(await pull(), before);
    await kindle.goto(home);
    await kindle.getByText(title, { exact: true }).first().click();
    await kindle.getByLabel("Chapter", { exact: true }).fill("Chapter 2");
    await kindle.getByLabel("Chapter URL").fill(chapter + "2");
    await click(kindle, "Save bookmark");
    assert.match(await kindle.locator("main").innerText(), /Saved to your library/);
    const after = await pull();
    assert.equal(after.libraryId, before.libraryId);
    assert.equal(after.mutations.length, 2);
    assert.deepEqual(after.mutations[0], before.mutations[0]);
    assert.ok(JSON.stringify(after.mutations[1]).includes(chapter + "2"));
    await click(kindle, "Sign out");
    assert.match(await kindle.locator("main").innerText(), /Sign in with phone/);
    assert.deepEqual(await pull(), after);
    console.log("Kindle phone approval, read, bookmark, sync and logout passed", entry.provider);
  } finally {
    await browser?.close();
    proxy?.close();
    if (child.exitCode === null) {
      const done = once(child, "exit");
      child.kill("SIGTERM");
      await done;
    }
  }
}
