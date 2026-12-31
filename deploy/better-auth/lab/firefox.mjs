// Optional local check of Firefox's real redirect and identity APIs. web-ext
// installs a temporary add-on in a disposable profile, never the default one.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { issuer } from "../../../server/handoff-policy.mjs";

export async function firefoxIdentity(root, authorize) {
  const binary = process.env.LAB_FIREFOX;
  if (!binary) return;
  const dist = join(root, "dist-firefox");
  const file = join(dist, "manifest.json");
  const manifest = JSON.parse(readFileSync(file));
  const result = Promise.withResolvers();
  const prefix = "/" + randomUUID();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === prefix + "/authorize") {
      try {
        const target = await authorize(issuer + "/authorize" + url.search);
        res.writeHead(302, { location:target });
      } catch { res.writeHead(400); }
    } else if (url.pathname === prefix + "/report") {
      const step = url.searchParams.get("step");
      if (step === "passed") result.resolve();
      else if (/^[a-z-]{1,40}$/.test(step)) result.reject(Error("Firefox identity failed during " + step));
    } else res.writeHead(404);
    res.end();
  });
  await new Promise((resolve,reject) => server.once("error",reject).listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:" + server.address().port + prefix;
  const timeout = setTimeout(() => result.reject(Error("Firefox add-on timed out")), 45000);
  let child;
  try {
    manifest.host_permissions.push("http://127.0.0.1/*");
    manifest.background.scripts.push("identity-check.js");
    writeFileSync(file,JSON.stringify(manifest));
    writeFileSync(join(dist,"identity-check.js"),`
      import { getAuthPlatform } from "./lib/auth-platform.js";
      import { oauthRedirectUri } from "./lib/auth.js";
      import { interactiveLogin, refreshLogin } from "./lib/interactive-login.js";
      import { ISSUER, postCredential } from "./lib/sync-transport.js";
      import { getApiClientIdentity } from "./lib/api-client-identity.js";
      import { decodeJwtPayload } from "./lib/session-policy.js";
      const base = ` + JSON.stringify(base) + `;
      const send = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (url, init) => {
        if (!url.startsWith(ISSUER+"/extension/")) throw Error("Unexpected network request");
        return send(url.replace(ISSUER,"http://127.0.0.1:18894/better-auth"),init);
      };
      let step = "redirect";
      try {
        const platform = getAuthPlatform();
        const redirect = oauthRedirectUri(platform.redirectUri("oauth2"));
        for (const provider of ["google","apple"]) {
          step = provider + "-start";
          const grant = await interactiveLogin({authorize(url) {
            step = provider + "-authorize";
            return platform.authorize(base + "/authorize" + new URL(url).search);
          }}, provider, redirect, "");
          if (!grant) throw Error("No grant");
          step = provider + "-refresh";
          const subject = decodeJwtPayload(grant.access_token).sub;
          const next = await refreshLogin({provider, subject, refreshToken:grant.refresh_token});
          step = provider + "-logout";
          await postCredential("end",{refresh_token:next.refresh_token},getApiClientIdentity());
        }
        step = "passed";
      } finally {
        await send(base + "/report?step=" + step);
      }
    `);
    const home = join(root, "firefox-home");
    mkdirSync(join(home, "Library/Application Support/Firefox/Profiles"), { recursive:true });
    mkdirSync(join(home, "Downloads"), { recursive:true });
    mkdirSync(join(home, "Documents"), { recursive:true });
    child = spawn(join(root,"node_modules/.bin/web-ext"),
      ["run","--no-reload","--no-input","--source-dir",dist,"--firefox",binary,"--start-url","about:blank"],
      { cwd:root, env:{ ...process.env, HOME:home, CFFIXED_USER_HOME:home, MOZ_HEADLESS:"1" }, stdio:"inherit" });
    child.on("error",result.reject);
    child.on("exit",() => result.reject(Error("web-ext exited before completing Firefox checks")));
    await result.promise;
    console.log("Firefox add-on passed both real browser redirects, refresh and logout using signed fixtures");
  } finally {
    clearTimeout(timeout);
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const stopped = once(child, "exit");
      child.kill("SIGINT");
      await stopped;
    }
    server.close();
  }
}
