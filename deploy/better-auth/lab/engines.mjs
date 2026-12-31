// Exercise shipped JS inside real engines, substituting extension APIs and
// routing every network request to the disposable services on loopback.
import { firefox, webkit } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export async function testEngines(repo, entries, seeds, home) {
  const host = "http://127.0.0.1:18894";
  for (const [engine, platforms] of [
    [webkit, ["safari", "safari-ios-app"]],
    [firefox, ["firefox"]],
  ]) {
    mkdirSync(join(home, "Library/Application Support/Firefox/Profiles"), { recursive: true });
    mkdirSync(join(home, "Downloads"), { recursive: true });
    const dist = join(repo, "dist-" + platforms[0]);
    const version = JSON.parse(readFileSync(join(dist, "manifest.json"))).version;
    const browser = await engine.launch({
      timeout: 20000,
      ...(engine === firefox ? { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } } : {}),
    });
    try {
      for (const platform of platforms)
        for (const entry of entries) {
          const page = await browser.newPage();
          page.on("requestfailed", (req) =>
            console.log("Failed local path", new URL(req.url()).pathname.slice(0, 85)),
          );
          await page.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== host) return route.abort();
            if (url.pathname === "/")
              return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Test</title>" });
            if (/^\/(lib|sites)\/([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.js$/.test(url.pathname))
              return route.fulfill({ contentType: "text/javascript", path: join(dist, url.pathname) });
            if (url.pathname.startsWith("/better-auth/extension/")) return route.continue();
            if (!url.pathname.startsWith("/v1/sync")) return route.abort();
            const response = await route.fetch({
              url: "http://127.0.0.1:8792" + url.pathname + url.search,
              maxRedirects: 0,
            });
            return route.fulfill({ response });
          });
          await page.goto(host);
          const result = await page.evaluate(
            async ({ platform, subject, provider, token, version }) => {
              const origin = "https://api.novel.bghimire.com";
              const realFetch = globalThis.fetch.bind(globalThis);
              globalThis.fetch = (url, init) => realFetch(url.replace(origin, location.origin), init);
              const account = { subject, provider, sessionId: crypto.randomUUID() };
              const local = {
                "novel-tracker:auth": {
                  sessionId: account.sessionId,
                  active: { provider, subject, accessToken: token },
                },
              };
              let slot;
              const runtime = { getManifest: () => ({ version }) };
              globalThis.browser = {
                runtime,
                storage: {
                  local: {
                    get: async (key) => ({ [key]: structuredClone(local[key]) }),
                    set: async (obj) => Object.assign(local, structuredClone(obj)),
                    remove: async (key) => {
                      delete local[key];
                    },
                  },
                },
              };
              if (platform === "firefox") {
                runtime.getBrowserInfo = () => ({});
                globalThis.browser.identity = {};
              } else {
                if (platform === "safari-ios-app") runtime.containingApp = platform;
                runtime.sendNativeMessage = async (_, msg) => {
                  if (msg.type === "novel-tracker.sync-session") {
                    if (msg.operation === "write") slot = structuredClone(msg);
                    if (msg.operation === "clear") slot = undefined;
                    return { ok: true, record: slot?.binding === msg.binding ? slot.record : undefined };
                  }
                  if (msg.type !== "novel-tracker.http.request") throw Error("unexpected native message");
                  const response = await fetch(msg.url, {
                    method: msg.method,
                    headers: msg.headers,
                    body: msg.body || undefined,
                    redirect: "error",
                  });
                  return {
                    status: response.status,
                    body: await response.text(),
                    headers: Object.fromEntries(response.headers),
                  };
                };
              }
              const { syncAuthorization, clearSyncSession } = await import("/lib/sync-auth.js");
              const { getApiClientIdentity } = await import("/lib/api-client-identity.js");
              const { SyncClient } = await import("/lib/sync-client.js");
              const { createSyncState, createLocalMutation, materializeNovels } =
                await import("/lib/sync-core.js");
              const identity = getApiClientIdentity();
              if (identity.platform !== platform) throw Error("wrong platform");
              let state = createSyncState();
              state.syncAccountSubject = subject;
              const pass = () =>
                syncAuthorization({
                  identity,
                  account,
                  legacy: async () => token,
                  guard: async () => {},
                  readState: async () => state,
                });
              const client = (auth) => new SyncClient({ baseUrl: origin, clientIdentity: identity, ...auth });
              const legacy = pass();
              state = (await client(legacy).pull(state)).state;
              const [book] = materializeNovels(state);
              if (!book || book.title !== "Fixture " + provider || book.chapterHistory.length !== 1)
                throw Error("fixture library mismatch");
              await legacy.afterSync(state);
              const migrated = pass();
              if ((await migrated.getAccessToken()) === token) throw Error("handoff missing");
              const record = state.novels[book.id];
              state.pendingMutations.push(
                createLocalMutation(state, {
                  novelId: book.id,
                  generation: record.generation,
                  type: "novel.patch",
                  payload: { rating: book.rating === 3 ? 4 : 3 },
                }),
              );
              const pushed = await client(migrated).push(state);
              if (pushed.state.pendingMutations.length || pushed.rejected?.length) throw Error("edit failed");
              const checked = (await client(pass()).pull(createSyncState())).state;
              const [saved] = materializeNovels(checked);
              if (saved.title !== book.title || saved.chapterHistory.length !== 1 || saved.rating === book.rating)
                throw Error("readback");
              await clearSyncSession(account.sessionId, identity);
              return { platform, provider, cleared: (await pass().getAccessToken()) === token };
            },
            {
              platform,
              version, subject: entry.subject,
              provider: entry.provider,
              token: seeds.get(entry.provider).access_token,
            },
          );
          assert.equal(result.cleared, true);
          console.log("Read / migrate / write / read back / clear", result.platform, result.provider);
          await page.close();
        }
    } finally {
      await browser.close();
    }
  }
}
