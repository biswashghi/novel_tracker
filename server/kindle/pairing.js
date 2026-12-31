import { randomBytes, randomInt } from "node:crypto";
import { issuer, origin } from "../handoff-policy.mjs";
import { accountAvailable } from "../sync-access.js";
import { digest } from "../sync-rollout.mjs";
import { SYNC_PROVIDERS, isVerifier } from "../../src/lib/sync-protocol.js";
import { page, field, escape } from "./views.js";

export const pairingSeconds = 600;
const phoneCookie = "__Host-nt-kindle-phone";
const maxAttemptsPerMinute = 120;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const random = () => randomBytes(32).toString("base64url");
const codeKey = code => String(code ?? "").toUpperCase().replace(/[-\s]/g, "");
const connect = "/kindle/connect";
const unavailable = () => page('<h1>Pairing unavailable</h1><p>Check the code or start again on your Kindle.</p>');
const decisionPath = "/kindle/approve";
const cookie = (reply, value) => reply.header("Set-Cookie",
  phoneCookie + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + (value ? pairingSeconds : 0));

function phone(req) {
  return req.headers.cookie?.split(/;\s*/).find(p => p.startsWith(phoneCookie + "="))?.slice(phoneCookie.length + 1);
}

function csrf(key) {
  return digest("kindle-phone:" + key, "base64url");
}

function chooseProvider(code, key) {
  return page('<section class="intro"><h1>Connect your Kindle</h1>' +
    '<p>Enter the code on your Kindle and sign in to your Novel Tracker account.</p>' +
    '<form method="post" action="' + connect + '">' + field("csrf", csrf(key)) +
    '<p><label for="user_code">Kindle code</label></p>' +
    '<input id="user_code" name="user_code" maxlength="9" required autocomplete="off" value="' + escape(code) + '">' +
    '<button class="solid" name="provider" value="google">Sign in with Google</button>' +
    '<button name="provider" value="apple">Sign in with Apple</button></form></section>');
}

function confirmation({ user_code, remember, phone: { email, key } }) {
  return page('<section class="intro"><h1>Allow this Kindle?</h1><strong class="code">' + escape(user_code) +
    '</strong><p>Only approve if this code is on the Kindle in front of you.</p><p>It will be able to read and edit the library for <b>' +
    escape(email) + '</b> ' + (remember ? 'for 30 days after each visit, up to 90 days.' : 'for 8 hours.') +
    '</p><form method="post" action="' + decisionPath + '">' + field("csrf", csrf(key)) +
    '<button class="solid" name="decision" value="allow">Approve Kindle</button>' +
    '<button name="decision" value="deny">Decline</button></form></section>');
}

// Device codes and approval decisions live only for the pairing window. The
// Kindle never receives the phone cookie, provider response or an OAuth token.
export function kindlePairing(identity, database) {
  const devices = new Map();
  const phones = new Map();
  let attempts = 0, windowStart = Date.now();
  function forget(grant) {
    if (grant.phone) phones.delete(grant.phone.key);
    grant.phone = null;
  }
  function cancel(grant) {
    forget(grant);
    if (devices.get(grant.code) === grant) devices.delete(grant.code);
    grant.status = "denied";
    delete grant.subject;
  }
  function start(remember) {
    const now = Date.now();
    for (const grant of devices.values()) if (now >= grant.expires) cancel(grant);
    let code;
    do {
      code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
    } while (devices.has(code));
    const grant = { code, remember, status: "waiting", expires: now + pairingSeconds * 1000,
      user_code: code.slice(0, 4) + "-" + code.slice(4), verification_uri: origin + connect };
    devices.set(code, grant);
    return grant;
  }
  function valid(grant) {
    return grant && devices.get(grant.code) === grant && Date.now() < grant.expires;
  }
  async function active(subject) {
    const result = await identity(subject, { action: "active" });
    return result.active === true && await accountAvailable(database, subject);
  }
  async function poll(grant) {
    if (!valid(grant)) return "denied";
    if (grant.status !== "approved") return "pending";
    const subject = grant.subject;
    if (!await active(subject) || !valid(grant)) return "denied";
    cancel(grant);
    return { subject };
  }

  function register(app, route) {
    const options = { ...route, config: { ...route.config, kindlePhone: true } };
    const fail = reply => reply.code(400).send(unavailable());
    app.get(connect, options, async (req, reply) => {
      const key = random();
      cookie(reply, key);
      return chooseProvider(req.query.user_code, key);
    });
    app.post(connect, options, async (req, reply) => {
      if (Date.now() - windowStart >= 60_000) {
        attempts = 0;
        windowStart = Date.now();
      }
      if (++attempts > maxAttemptsPerMinute) return reply.code(429).send(unavailable());
      const grant = devices.get(codeKey(req.body.user_code));
      const provider = req.body.provider;
      if (!valid(grant) || grant.status !== "waiting" || !SYNC_PROVIDERS.includes(provider)) return fail(reply);
      const attempt = { key: random(), provider, state: random(), verifier: random() };
      grant.status = "authorizing";
      grant.phone = attempt;
      phones.set(attempt.key, grant);
      try {
        const { request } = await identity(attempt.state, { provider, action: "start",
          challenge: digest(attempt.verifier, "base64url") });
        if (!request || !valid(grant)) return fail(reply);
        cookie(reply, attempt.key);
        return reply.redirect(issuer + "/authorize?" + new URLSearchParams({ request }), 303);
      } catch (error) {
        cancel(grant);
        throw error;
      }
    });
    app.get("/kindle/callback", options, async (req, reply) => {
      const grant = phones.get(phone(req));
      if (!valid(grant) || grant.status !== "authorizing" || grant.phone.state !== req.query.state) return fail(reply);
      if (req.query.error || !req.query.code) {
        cancel(grant);
        cookie(reply, "");
        return page("<p>Sign-in cancelled. You can start again on your Kindle.</p>");
      }
      grant.status = "redeeming";
      const { state, provider, verifier, key } = grant.phone;
      try {
        const { subject, email } = await identity(state, { action: "redeem", provider, verifier, code: req.query.code });
        if (!valid(grant) || !subject || !email) return fail(reply);
        grant.phone = { key, email, subject };
        grant.status = "confirm";
        return reply.redirect(decisionPath, 303);
      } catch (error) {
        cancel(grant);
        throw error;
      }
    });
    app.get(decisionPath, options, async (req, reply) => {
      const grant = phones.get(phone(req));
      return valid(grant) && grant.status === "confirm" ? confirmation(grant) : fail(reply);
    });
    app.post(decisionPath, options, async (req, reply) => {
      const grant = phones.get(phone(req));
      if (!valid(grant) || grant.status !== "confirm") return fail(reply);
      cookie(reply, "");
      if (req.body.decision !== "allow") {
        cancel(grant);
        return page("<p>Access declined. Your library remains private.</p>");
      }
      grant.subject = grant.phone.subject;
      forget(grant);
      grant.status = "approved";
      return page("<h1>Kindle approved</h1><p>Tap <b>Open my library</b> on your Kindle. You can close this page.</p>");
    });
  }
  return { register, start, poll, active, cancel };
}

export function validPhonePost(req) {
  const key = phone(req);
  return isVerifier(key) && req.body?.csrf === csrf(key) && (!req.headers.origin || req.headers.origin === origin);
}
