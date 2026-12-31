// Exercise shipped JS inside real engines, substituting extension APIs and
// routing every network request to the disposable services on loopback.
import { firefox, webkit } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export async function testEngines(repo, entries, seeds, home, authorize) {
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
            if (!url.pathname.startsWith("/v1/sync") && url.pathname !== "/v1/chapters/lookup") return route.abort();
            const response = await route.fetch({
              url: "http://127.0.0.1:8792" + url.pathname + url.search,
              maxRedirects: 0,
            });
            return route.fulfill({ response });
          });
          await page.exposeFunction("completeProvider", authorize);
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
              let slot, shared;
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
                globalThis.browser.identity = {
                  getRedirectURL: () => "https://fixture.extensions.allizom.org/oauth2",
                  launchWebAuthFlow: ({url}) => globalThis.completeProvider(url)
                };
              } else {
                if (platform === "safari-ios-app") runtime.containingApp = platform;
                runtime.sendNativeMessage = async (_, msg) => {
                  if (msg.type === "novel-tracker.oauth.authorize") return {callbackUrl: await globalThis.completeProvider(msg.authorizationUrl)};
                  if (msg.type === "novel-tracker.auth.get") return {session:shared};
                  if (msg.type === "novel-tracker.auth.store") { shared = structuredClone(msg.session); return {stored:true}; }
                  if (msg.type === "novel-tracker.auth.clear") {
                    const active = shared;
                    shared = null;
                    if (active) {
                      const { revoke, ISSUER } = await import("/lib/sync-transport.js");
                      await revoke({...active, issuer:ISSUER}, identity);
                    }
                    return {cleared:true};
                  }
                  if (msg.type === "novel-tracker.sync-session") {
                    if (msg.operation === "reserveRefresh") {
                      if (!shared || shared.refreshToken !== msg.expected.refreshToken ||
                          shared.accessToken !== msg.expected.accessToken) throw Error("stale shared refresh");
                      return {ok:true};
                    }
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
              const cleared = (await pass().getAccessToken()) === token;
              const auth = await import("/lib/auth.js");
              local[auth.AUTH_STORAGE_KEY] = {active:null, lastSubject:subject, lastProvider:provider};
              for (let round = 0; round < 2; round++) {
                const profile = await auth.signIn({provider});
                if (!profile.directLogin || profile.subject !== subject || profile.needsAccountConfirmation) {
                  throw Error("direct login was not selected");
                }
                const active = () => auth.getAccessToken({account:profile});
                const prior = await active();
                const refreshed = await auth.getAccessToken({account:profile,forceRefresh:true});
                if (!refreshed || prior === refreshed) throw Error("direct rotation");
                const direct = client(syncAuthorization({account:profile,identity,legacy:active}));
                const catalog = await direct.request("/v1/chapters/lookup", {method:"POST",
                  body:JSON.stringify({works:[{site:"readnovelfull",id:"test-book"}]})});
                if (!Array.isArray(catalog.results)) throw Error("catalog failed");
                const restored = (await direct.pull(createSyncState())).state;
                const [original] = materializeNovels(restored);
                if (restored.libraryId !== checked.libraryId || original.title !== saved.title ||
                    original.chapterHistory.length !== 1) throw Error("direct library mismatch");
                if (!round) {
                  restored.pendingMutations.push(createLocalMutation(restored, { novelId: original.id,
                    generation: restored.novels[original.id].generation, type:"novel.patch",
                    payload:{ rating: saved.rating === 4 ? 3 : 4 } }));
                  if ((await direct.push(restored)).state.pendingMutations.length) throw Error("direct write");
                } else if (original.rating === saved.rating) throw Error("direct write missing after re-login");
                await auth.signOut(profile);
              }
              return { platform, provider, cleared };
            },
            {
              platform,
              version, subject: entry.subject,
              provider: entry.provider,
              token: seeds.get(entry.provider).access_token,
            },
          );
          assert.equal(result.cleared, true);
          console.log("Handoff / login / catalog / write / logout / re-login", result.platform, result.provider);
          await page.close();
        }
    } finally {
      await browser.close();
    }
  }
}
