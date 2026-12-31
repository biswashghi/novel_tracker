import { createHash, randomBytes } from "node:crypto";
import { jwtVerify } from "jose";
import { pairingSeconds } from "./pairing.js";

const CLIENT = "novel-tracker-kindle";
const sessionKey = () => randomBytes(32).toString("base64url");
const SESSION_SECONDS = 8 * 60 * 60;

const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
const digest = (id) => createHash("sha256").update(id).digest();

// Only a hash of the random cookie and session metadata persist. Derive
// an independent CSRF value so open forms survive a process restart.
function remembered(id, subject, expires) {
  return { id, subject, expires, remembered: true, csrf: digest("csrf:" + id).toString("base64url") };
}

export function kindleSessions({ database, issuer, jwks, identityBase, device, fetchImpl = fetch }) {
  const sessions = new Map();
  const secure = Boolean(device) || issuer.startsWith("https:");
  const cookie = secure ? "__Host-nt-kindle" : "nt-kindle";
  // A new namespace invalidates legacy remembered cookies without touching
  // any library rows or relying on the user to clear browser data.
  const prefix = device ? "ba_" : "r_";
  const endpoint = (identityBase || issuer) + "/protocol/openid-connect/";
  let windowStart = Date.now();
  let starts = 0;

  async function request(path, params) {
    const response = await fetchImpl(endpoint + path, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ client_id: CLIENT, ...params })
    });
    if (response.status >= 500) throw new Error("Identity service unavailable");
    return response.json();
  }

  async function current(req) {
    const id = req.headers.cookie?.split(/;\s*/).find((pair) => pair.startsWith(cookie + "="))?.slice(cookie.length + 1);
    const now = Date.now();
    if (id?.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(id.slice(prefix.length))) {
      // The in-process object holds only transient request and navigation
      // state. Check Postgres even on cache hits to honor remote sign-out.
      const { rows: [row] } = await database.query(
        "SELECT subject, expires_at FROM kindle_sessions WHERE token_hash = $1 AND expires_at > $2",
        [digest(id), new Date(now)]);
      if (!row) {
        sessions.delete(id);
        return null;
      }
      const active = sessions.get(id) || remembered(id, row.subject, row.expires_at.getTime());
      active.expires = row.expires_at.getTime();
      sessions.set(id, active);
      return active;
    }
    const session = sessions.get(id);
    if (session?.expires > now) return session;
    sessions.delete(id);
    return null;
  }

  function setCookie(reply, id, seconds) {
    reply.header("Set-Cookie", `${cookie}=${id}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
  }

  async function renew(reply, session) {
    const now = Date.now();
    const { rows: [row] } = await database.query(
      `UPDATE kindle_sessions
       SET expires_at = LEAST(created_at + interval '2160 hours', GREATEST(expires_at, $3))
       WHERE token_hash = $1 AND expires_at > $2 RETURNING expires_at`,
      [digest(session.id), new Date(now), new Date(now + REMEMBER_SECONDS * 1000)]);
    if (!row) return false;
    session.expires = row.expires_at.getTime();
    setCookie(reply, session.id, Math.floor((session.expires - now) / 1000));
    return true;
  }

  function replace(reply, previous, data, seconds) {
    if (previous) sessions.delete(previous.id);
    const id = sessionKey();
    const session = { ...data, id, csrf: sessionKey(), expires: Date.now() + seconds * 1000 };
    sessions.set(id, session);
    setCookie(reply, id, seconds);
    return session;
  }

  async function start(reply, remember) {
    const now = Date.now();
    if (now - windowStart >= 60000) {
      starts = 0;
      windowStart = now;
      for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
    }
    if (++starts > 60 || sessions.size >= 5000) return null;
    if (device) {
      const grant = device.start(remember);
      return replace(reply, null, { grant, remember }, pairingSeconds);
    }
    const grant = await request("auth/device", { scope: "openid" });
    if (!grant.device_code || !grant.user_code || !(grant.expires_in > 0) ||
        new URL(grant.verification_uri).origin !== new URL(issuer).origin) {
      throw new Error("Device sign-in unavailable");
    }
    const interval = Math.max(5, Number(grant.interval) || 5) * 1000;
    return replace(reply, null, { grant, remember, interval, next: now + interval }, Math.min(pairingSeconds, grant.expires_in));
  }

  function revoke(session) {
    if (device && session.grant) device.cancel(session.grant);
    session.cancelled = true;
    session.advance = null;
    sessions.delete(session.id);
  }

  function deleteRemembered(id) {
    return database.query("DELETE FROM kindle_sessions WHERE token_hash = $1", [digest(id)]);
  }

  async function rememberDevice(reply, grant, subject) {
    const now = Date.now();
    const expires = now + REMEMBER_SECONDS * 1000;
    const id = prefix + sessionKey();
    await database.query(
      "INSERT INTO kindle_sessions (token_hash, subject, created_at, expires_at) VALUES ($1, $2, $3, $4)",
      [digest(id), subject, new Date(now), new Date(expires)]);
    // Cancellation or expiry can race a pending database write.
    if (grant.cancelled || grant.expires <= Date.now()) {
      await deleteRemembered(id);
      return "denied";
    }
    sessions.delete(grant.id);
    sessions.set(id, remembered(id, subject, expires));
    setCookie(reply, id, REMEMBER_SECONDS);
    return "signed-in";
  }

  async function legacyPoll(session) {
    session.next = Date.now() + session.interval;
    const result = await request("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: session.grant.device_code
    });
    if (result.error === "slow_down") {
      session.interval += 5000;
      session.next = Date.now() + session.interval;
      return "pending";
    }
    if (result.error === "authorization_pending") return "pending";
    if (!result.id_token) return "denied";
    const { payload } = await jwtVerify(result.id_token, jwks, {
      issuer, audience: CLIENT, requiredClaims: ["sub", "exp"], algorithms: ["RS256"]
    });
    return { subject: payload.sub };
  }

  async function finish(reply, session) {
    if (session.checking || (!device && Date.now() < session.next)) return "pending";
    session.checking = true;
    try {
      const result = device ? await device.poll(session.grant) : await legacyPoll(session);
      if (typeof result === "string") return result;
      const { subject } = result;
      if (!sessions.has(session.id) || session.expires <= Date.now() || !subject) return "denied";
      if (session.remember) return await rememberDevice(reply, session, subject);
      replace(reply, session, { subject }, SESSION_SECONDS);
      return "signed-in";
    } finally {
      session.checking = false;
    }
  }

  async function end(reply, session, all = false) {
    revoke(session);
    if (all && session.subject) {
      for (const active of sessions.values()) {
        if (active.remembered && active.subject === session.subject) revoke(active);
      }
      await database.query("DELETE FROM kindle_sessions WHERE subject = $1", [session.subject]);
    } else if (session.remembered) {
      await deleteRemembered(session.id);
    }
    setCookie(reply, "", 0);
  }

  return { current, start, finish, renew, end };
}
