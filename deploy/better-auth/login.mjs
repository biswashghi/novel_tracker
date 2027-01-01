import { randomBytes, randomUUID } from "node:crypto";
import { jwtVerify } from "jose";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { HANDOFF, SYNC_PROVIDERS, isVerifier } from "../../src/lib/sync-protocol.js";
import { AUTH_API_CONTRACTS } from "../../src/lib/api-version.js";
import { issuer, kindleCallback, maxFormBytes, ticketSeconds } from "../../server/handoff-policy.mjs";
import { EmailInUse, identityDirectory } from "./directory.mjs";
import { bindingFor, digest, supportsLogin } from "../../server/sync-rollout.mjs";
import { check, consume } from "./grants.mjs";

const browserSeconds = 10 * 60;
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(HANDOFF.verifierBytes).toString("base64url");
const authorizePath = AUTH_API_CONTRACTS.v1.endpoints.authorize.path;
const callback = provider => issuer + "/callback/" + provider;
const cookieName = provider => "__Host-nt_login_" + provider;
const cookie = (provider, value) => cookieName(provider) + "=" + value +
  "; Secure; HttpOnly; SameSite=None; Path=/; Max-Age=" + (value ? browserSeconds : 0);
const chromeRedirect = "https://meciopmpdehijfmbgbagndgknlmbmjoa.chromiumapp.org/oauth2";
const safariRedirect = "noveltracker://oauth/callback";

export function allowedRedirect(platform, uri) {
  if (platform === "chrome") return uri === chromeRedirect;
  if (platform === "firefox") return /^http:\/\/127\.0\.0\.1\/mozoauth2\/[a-z0-9-]{1,80}$/.test(uri);
  return (platform === "safari" || platform === "safari-ios-app") && uri === safariRedirect;
}

function encryptedFlow(key) {
  return {
    seal: (purpose, data, seconds = browserSeconds) => symmetricEncrypt({ key,
      data: JSON.stringify({ purpose, data, expires: now() + seconds }) }),
    async open(purpose, value) {
      check(value && value.length <= maxFormBytes);
      const envelope = JSON.parse(await symmetricDecrypt({ key, data: value }));
      check(envelope.purpose === purpose && envelope.expires > now());
      return envelope.data;
    }
  };
}

async function providerClaims(adapter, code, flow) {
  const { idToken, refreshToken } = await adapter.validateAuthorizationCode({
    code, codeVerifier: flow.verifier, redirectURI: callback(adapter.id)
  });
  const { issuer, algorithms, jwks, audience } = adapter.idToken;
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer, algorithms, audience, maxTokenAge: browserSeconds,
    requiredClaims: ["exp", "iat", "sub", "nonce"]
  });
  check(payload.nonce === flow.nonce && payload.sub);
  return { upstream: payload.sub, refreshToken, email: payload.email,
    verified: payload.email_verified === true || payload.email_verified === "true" };
}

// Better Auth performs provider authorization and code exchange. Match only
// a verified provider subject. Only the directory can authorize registration.
export function interactiveLogin({ db, config, providers, secret, redirectAllowed = allowedRedirect, send = fetch }) {
  check(config.interactive && (config.directory || config.mode === "owner-v1"));
  const directory = identityDirectory(db, config);
  const box = encryptedFlow(secret);
  const providerFor = id => providers.find(p => p.id === id);
  const enabled = (version, platform) => config.enrollment && supportsLogin(version, platform, config);

  async function start(form, { version, platform }) {
    const provider = form.get("provider"), redirect = form.get("redirect_uri");
    const state = form.get("state"), challenge = form.get("code_challenge");
    const hint = form.get("hint");
    const allowStart = config.directory || SYNC_PROVIDERS.some(id =>
      Buffer.from(config.subjects[id], "hex").toString("base64url") === hint);
    if (!enabled(version, platform) || !allowStart || !providerFor(provider)) return { available: false };
    check(redirectAllowed(platform, redirect) && isVerifier(state) && isVerifier(challenge));
    const request = await box.seal("launch", { provider, redirect, state, challenge, version, platform });
    return { request };
  }

  // Only a signed request from the API can launch or redeem a Kindle flow.
  // Its receipt is never exchangeable for an extension access or refresh token.
  function validLaunch(flow) {
    if (flow.platform === "kindle") {
      return config.enrollment && config.directory && flow.redirect === kindleCallback && flow.revision === config.revision;
    }
    return enabled(flow.version, flow.platform) && redirectAllowed(flow.platform, flow.redirect);
  }

  async function launch(search, reply) {
    const flow = await box.open("launch", search.get("request"));
    check(validLaunch(flow));
    if (search.has("redirect_uri")) check(search.get("redirect_uri") === flow.redirect);
    const provider = providerFor(flow.provider);
    const challenge = { ...flow, verifier: random(), nonce: random(), csrf: random() };
    const target = await provider.createAuthorizationURL({
      state: challenge.csrf, codeVerifier: challenge.verifier, redirectURI: callback(provider.id)
    });
    check(target.protocol === "https:" && target.searchParams.get("state") === challenge.csrf);
    // Better Auth filters nonce out of generic additionalParams. Bind the
    // signed provider response to this browser transaction explicitly.
    target.searchParams.set("nonce", challenge.nonce);
    return reply(target.href, cookie(provider.id, await box.seal("browser", challenge)));
  }

  async function resolve(provider, params, flow) {
    const claims = await providerClaims(providerFor(provider), params.get("code"), flow);
    const { refreshToken } = claims;
    if (provider === "apple") check(refreshToken);
    const entry = await directory.resolve(provider, claims);
    if (!entry) {
      check(!config.registration);
      return null;
    }
    const { id: sub, email, pin } = entry;
    if (provider === "apple") {
      const encrypted = await symmetricEncrypt({ key: secret, data: refreshToken });
      await db.query(`INSERT INTO ba.apple_revocation(subject,encrypted_token) VALUES ($1,$2)
        ON CONFLICT(subject) DO UPDATE SET encrypted_token=EXCLUDED.encrypted_token`, [sub, encrypted]);
    }
    return box.seal("receipt", { sub, email, provider, pin, jti: randomUUID(), challenge: flow.challenge,
      version: flow.version, platform: flow.platform, revision: flow.revision,
      pairing: flow.platform === "kindle" ? flow.state : undefined, exp: now() + ticketSeconds }, ticketSeconds);
  }

  async function finish(provider, params, cookies, reply) {
    const prefix = cookieName(provider) + "=";
    const flow = await box.open("browser", cookies.split(/;\s*/).find(c => c.startsWith(prefix))?.slice(prefix.length));
    check(flow.provider === provider && params.get("state") === flow.csrf && validLaunch(flow));
    const target = new URL(flow.redirect);
    target.searchParams.set("state", flow.state);
    if (params.has("error")) target.searchParams.set("error", "cancelled");
    else {
      check(params.get("code"));
      const code = await resolve(provider, params, flow);
      if (code) target.searchParams.set("code", code);
      else target.searchParams.set("error", "use_keycloak");
    }
    return reply(target.href, cookie(provider, ""));
  }

  async function consumeReceipt(code, verifier, version, platform, pairing) {
    const proof = await box.open("receipt", code);
    check(version === proof.version && platform === proof.platform &&
      (platform !== "kindle" || (proof.revision === config.revision &&
        proof.provider === pairing.provider && proof.pairing === pairing.sub)) &&
      isVerifier(verifier) && digest(verifier, "base64url") === proof.challenge &&
      (await directory.bySubject(proof.sub))?.pin === proof.pin);
    await consume(db, proof, upstream =>
      bindingFor({ subject: proof.sub, provider: proof.provider, upstream }).pin === proof.pin);
    return proof;
  }

  async function kindle({ action, sub, provider, challenge, code, verifier }, version) {
    check(isVerifier(sub) && providerFor(provider));
    if (action === "start") {
      check(isVerifier(challenge));
      const request = await box.seal("launch", { provider, redirect: kindleCallback, state: sub,
        challenge, platform: "kindle", version, revision: config.revision });
      return { request };
    }
    check(action === "redeem");
    const proof = await consumeReceipt(code, verifier, version, "kindle", { provider, sub });
    return { subject: proof.sub, email: proof.email };
  }

  async function redeem(form, { version, platform }, sessions) {
    check(enabled(version, platform));
    const verifier = form.get("code_verifier");
    const proof = await consumeReceipt(form.get("code"), verifier, version, platform);
    return { ...await sessions.open(proof, verifier), email: proof.email };
  }

  async function revokeApple(hash) {
    await directory.apple(hash);
    const { rows } = await db.query(`SELECT encrypted_token FROM ba.apple_revocation
      WHERE encode(sha256(convert_to(subject,'UTF8')),'hex')=$1`, [hash]);
    check(rows.length === 1);
    const token = await symmetricDecrypt({ key: secret, data: rows[0].encrypted_token });
    const { clientId, clientSecret } = providerFor("apple").options;
    const response = await send("https://appleid.apple.com/auth/revoke", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(HANDOFF.requestMs),
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, token, token_type_hint: "refresh_token" })
    });
    if (!response.ok && !(response.status === 400 && (await response.json()).error === "invalid_grant")) {
      throw Error("Apple unavailable");
    }
    return { ok: true };
  }
  return { start, launch, finish, redeem, kindle, revokeApple };
}

export async function loginRoute(login, req, res) {
  const target = new URL(req.url, issuer);
  const provider = SYNC_PROVIDERS.find(id => target.pathname === HANDOFF.path + "/callback/" + id);
  if (!login || (!provider && target.pathname !== authorizePath)) return false;
  const redirect = (location, cookie) => {
    res.writeHead(303, { location, "set-cookie": cookie, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    res.end();
  };
  try {
    const apple = provider === "apple";
    check(req.method === (apple ? "POST" : "GET"));
    if (!provider) await login.launch(target.searchParams, redirect);
    else {
      let body = "";
      if (apple) {
        check(req.headers["content-type"]?.split(";")[0] === "application/x-www-form-urlencoded");
        for await (const part of req) {
          body += part;
          check(Buffer.byteLength(body) <= maxFormBytes * 2);
        }
      }
      await login.finish(provider, apple ? new URLSearchParams(body) : target.searchParams,
        req.headers.cookie || "", redirect);
    }
  } catch (error) {
    res.writeHead(400, { "cache-control": "no-store", "content-type": "text/plain" });
    res.end(error instanceof EmailInUse
      ? `This email already has an account. Close this page and sign in with ${error.provider === "apple" ? "Apple" : "Google"}.`
      : "Sign-in could not be verified. Close this page and try again.");
  }
  return true;
}
