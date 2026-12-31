import { chromium } from "@playwright/test";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
export function build(root, upgrade = false) {
  if (upgrade) {
    // Redirect only transport in this disposable build. The issuer and audience stay identical.
    const script = join(root, "scripts/build.mjs"),
      http = join(root, "src/lib/platform-http.js");
    writeFileSync(
      script,
      readFileSync(script, "utf8").replace(
        'API_BASE_URL = "http://localhost:8792";',
        'API_BASE_URL = "https://api.novel.bghimire.com";',
      ),
    );
    // Unpacked Chromium profiles can reuse the previous worker script cache on startup.
    const manifest = join(root, "src/manifest.json"),
      m = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(
      join(root, "src/background-upgrade.js"),
      readFileSync(join(root, "src", m.background.service_worker)),
    );
    m.background.service_worker = "background-upgrade.js";
    writeFileSync(manifest, JSON.stringify(m));
    writeFileSync(
      http,
      readFileSync(http, "utf8").replace(
        "return fetch(url, options);",
        'return fetch(url.replace("https://api.novel.bghimire.com",url.includes("/better-auth/")?"http://localhost:18894":"http://localhost:8792"),options);',
      ),
    );
  }
  writeFileSync(join(root, "src/pilot.html"), "<!doctype html><title>Isolated upgrade</title>");
  execFileSync(
    process.execPath,
    ["scripts/build.mjs", "--env=local", "--version-override=" + (upgrade ? "1.8.3" : "1.8.1.2")],
    { cwd: root },
  );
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
        if (phase === "upgrade") {
          requireState(chrome.runtime.getManifest().version === "1.8.3", "upgrade build not loaded");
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
    return Number(summary.cursor);
  } finally {
    await ctx.close();
  }
}
