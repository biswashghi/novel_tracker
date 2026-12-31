import { chromium } from "@playwright/test";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
export function build(root, version) {
  writeFileSync(join(root, "src/pilot.html"), "<!doctype html><title>Isolated upgrade</title>");
  execFileSync(process.execPath, ["scripts/build.mjs", "--env=local", "--version-override=" + version], { cwd: root });
  const dist = join(root, "dist");
  const manifest = join(dist, "manifest.json");
  const m = JSON.parse(readFileSync(manifest, "utf8"));
  // Separate worker names also defeat the unpacked worker script cache.
  const entry = "lab-" + version + ".js";
  writeFileSync(join(dist, entry), 'import "./loopback.js"; import "./' + m.background.service_worker + '";');
  m.background.service_worker = entry;
  writeFileSync(manifest, JSON.stringify(m));
  writeFileSync(join(dist, "lib/config.js"), `
    export const API_BASE_URL = "https://api.novel.bghimire.com";
    export const AUTH_ISSUER = "http://localhost:8793/realms/novel-tracker";
    export const AUTH_PROVIDERS = [{id:"google",idpHint:"google"}, {id:"apple",idpHint:"apple"}];
  `);
  writeFileSync(join(dist, "loopback.js"), `
    const send = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (url, init) => {
      const target = new URL(url);
      if (target.origin === "https://api.novel.bghimire.com") {
        const port = target.pathname.startsWith("/better-auth/") ? 18894 : 8792;
        return send("http://localhost:" + port + target.pathname + target.search, init);
      }
      if (target.hostname !== "localhost") throw Error("Nonlocal test request");
      return send(url, init);
    };
  `);
}
export async function runBrowser(root, provider, phase, tokens, subject, allowed) {
  const dist = join(root, "dist");
  const ctx = await chromium.launchPersistentContext(join(root, provider), {
    channel: "chromium",
    headless: true,
    args: ["--disable-extensions-except=" + dist, "--load-extension=" + dist, "--no-first-run"],
  });
  try {
    const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 12000 }));
    console.log("Worker", phase, await worker.evaluate(() => chrome.runtime.getManifest().version));
    allowed.add("chrome-extension://" + new URL(worker.url()).hostname);
    const page = await ctx.newPage();
    await page.goto("chrome-extension://" + new URL(worker.url()).hostname + "/pilot.html");
    if (phase === "restart") {
      await worker.evaluate(() => {
        globalThis.browser = { runtime: chrome.runtime, storage: chrome.storage, identity: {
          getRedirectURL: () => "https://meciopmpdehijfmbgbagndgknlmbmjoa.chromiumapp.org/oauth2",
          async launchWebAuthFlow({ url }) {
            if (!url.startsWith("https://api.novel.bghimire.com/better-auth/authorize?")) throw Error("unexpected issuer");
            const res = await fetch("http://localhost:18894/lab/authorize", { method:"POST", body:url });
            if (!res.ok) throw Error("fixture callback");
            return res.text();
          }
        } };
      });
    }
    const summary = await page.evaluate(
      async ({ phase, provider, tokens, subject }) => {
        const load = (name) => import(chrome.runtime.getURL("lib/" + name + ".js"));
        const { getAccountStatus, getAccessToken, AUTH_STORAGE_KEY } = await load("auth");
        const { getSyncState, getNovels } = await load("storage");
        const msg = (type, payload) => chrome.runtime.sendMessage({ type: "novel-tracker:" + type, payload });
        const raw = async () => (await chrome.storage.local.get(AUTH_STORAGE_KEY))[AUTH_STORAGE_KEY];
        const requireState = (ok, where) => {
          if (!ok) throw Error(where);
        };
        if (phase === "seed") {
          requireState(!(await raw()), "profile not empty");
          await chrome.storage.local.set({
            [AUTH_STORAGE_KEY]: {
              active: {
                provider,
                subject,
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                idToken: tokens.id_token,
                expiresAt: Date.now() + 240000,
              },
              sessionId: crypto.randomUUID(),
              lastSubject: subject,
              lastProvider: provider,
            },
          });
          await msg("sync-now");
          const created = await msg("library-upsert", {
            title: "Fixture " + provider,
            novelHomeUrl: "https://example.org/" + provider,
            lastReadChapterUrl: "https://example.org/" + provider + "/1",
            lastReadChapterLabel: "Chapter 1",
            sourceSite: "example.org",
          });
          requireState(!created.error, "seed edit failed");
        }
        const before = await getAccountStatus();
        requireState(
          before.subject === subject && before.provider === provider && before.signedIn,
          "old session unavailable",
        );
        if (phase === "upgrade" || phase === "pilot") {
          requireState(chrome.runtime.getManifest().version === (phase === "pilot" ? "1.8.2" : "1.8.3"), "upgrade build not loaded");
          const original = await raw();
          requireState(!original.active.issuer, "not legacy");
          await msg("sync-now");
          const upgraded = (await chrome.storage.local.get("novel-tracker:sync-session"))[
            "novel-tracker:sync-session"
          ];
          requireState(
            upgraded?.subject === subject &&
              upgraded.provider === provider &&
              upgraded.sessionId === original.sessionId,
            "candidate activation",
          );
          requireState((await raw()).active.refreshToken === original.active.refreshToken, "legacy preserved");
        }
        if (phase === "restart") {
          const key = "novel-tracker:sync-session";
          const prior = (await chrome.storage.local.get(key))[key];
          requireState(prior.issuer?.endsWith("/better-auth"), "issuer persistence");
          await chrome.storage.local.set({ [key]: { ...prior, expiresAt: 0 } });
          await msg("sync-now");
          requireState(
            prior.refreshToken !== (await chrome.storage.local.get(key))[key]?.refreshToken,
            "rotated on restart",
          );
          const [book] = await getNovels();
          const edit = await msg("library-update", { id: book.id, patch: { rating: 3 } });
          requireState(edit.updated, "post-upgrade edit");
        }
        const res = await msg("sync-now"),
          state = await getSyncState(),
          books = await getNovels();
        requireState(
          res.sync?.state === "synced" && res.account.subject === subject && !state.pendingMutations.length,
          "sync",
        );
        requireState(
          books.length === 1 && books[0].title === "Fixture " + provider && books[0].chapterHistory.length === 1,
          "library changed",
        );
        if (phase === "restart") requireState(books[0].rating === 3, "rating lost");
        return {
          cursor: state.cursor,
          provider,
          phase,
          books: books.length,
          history: books[0].chapterHistory.length,
          pending: state.pendingMutations.length,
        };
      },
      { phase, provider, tokens, subject },
    );
    assert.ok(Number(summary.cursor) > 0);
    console.log(JSON.stringify(summary));
    if (phase === "restart") {
      await page.evaluate(async ({provider, subject}) => {
        const msg = (type,payload) => chrome.runtime.sendMessage({type:"novel-tracker:"+type,payload});
        const { getNovels, getSyncState } = await import(chrome.runtime.getURL("lib/storage.js"));
        const key = "novel-tracker:auth";
        const before = await getSyncState();
        for (let round = 0; round < 2; round++) {
          const out = await msg("account-sign-out");
          if (out.account?.signedIn) throw Error("logout failed");
          const result = await msg("account-sign-in", {provider});
          if (!result.account?.directLogin || result.account.subject !== subject ||
              result.account.needsAccountConfirmation) throw Error("direct login failed " + (result.error || ""));
          const primary = (await chrome.storage.local.get(key))[key];
          const previous = primary.active.refreshToken;
          primary.active.expiresAt = 0;
          await chrome.storage.local.set({ [key]: primary });
          const synced = await msg("sync-now");
          if (synced.sync?.state !== "synced" || (await chrome.storage.local.get(key))[key].active.refreshToken === previous)
            throw Error("direct refresh failed");
          const [book] = await getNovels();
          if (book.rating !== 3 + round || book.chapterHistory.length !== 1 ||
            (await getSyncState()).libraryId !== before.libraryId) throw Error("login changed the library");
          if (!round) {
            await msg("library-update", { id: book.id, patch: { rating: 4 } });
            await msg("sync-now");
          }
        }
      }, { provider, subject });
      console.log("Direct sign-out, re-login, refresh, write and readback", provider);
    }
    return Number(summary.cursor);
  } finally {
    await ctx.close();
  }
}
