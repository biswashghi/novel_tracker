import { randomBytes } from "node:crypto";
import { jwtVerify } from "jose";

const CLIENT = "novel-tracker-kindle";
const sessionKey = () => randomBytes(32).toString("base64url");
const SESSION_SECONDS = 8 * 60 * 60;

// This is a web login. Only Keycloak sees credentials. After checking the ID
// token, keep the subject in the API process and discard all OAuth tokens.
export function kindleSessions({ issuer, jwks, identityBase, fetchImpl = fetch }) {
  const sessions = new Map();
  const secure = issuer.startsWith("https:");
  const cookie = secure ? "__Host-nt-kindle" : "nt-kindle";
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

  function current(req) {
    const id = req.headers.cookie?.split(/;\s*/).find((pair) => pair.startsWith(cookie + "="))?.slice(cookie.length + 1);
    const session = sessions.get(id);
    if (session?.expires > Date.now()) return session;
    sessions.delete(id);
    return null;
  }

  function replace(reply, previous, data, seconds) {
    if (previous) sessions.delete(previous.id);
    const id = data ? sessionKey() : "";
    const session = { ...data, id, csrf: sessionKey(), expires: Date.now() + seconds * 1000 };
    if (data) sessions.set(id, session);
    reply.header("Set-Cookie", `${cookie}=${id}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
    return session;
  }

  async function start(reply) {
    const now = Date.now();
    if (now - windowStart >= 60000) {
      starts = 0;
      windowStart = now;
      for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
    }
    if (++starts > 60 || sessions.size >= 5000) return null;
    const grant = await request("auth/device", { scope: "openid" });
    if (!grant.device_code || !grant.user_code || !(grant.expires_in > 0) ||
        new URL(grant.verification_uri).origin !== new URL(issuer).origin) {
      throw new Error("Device sign-in unavailable");
    }
    const interval = Math.max(5, Number(grant.interval) || 5) * 1000;
    return replace(reply, null, { grant, interval, next: now + interval }, Math.min(600, grant.expires_in));
  }

  async function finish(reply, session) {
    if (Date.now() < session.next || session.checking) return "pending";
    session.checking = true;
    try {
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
      if (!sessions.has(session.id) || session.expires <= Date.now() || !payload.sub) return "denied";
      replace(reply, session, { subject: payload.sub }, SESSION_SECONDS);
      return "signed-in";
    } finally {
      session.checking = false;
    }
  }

  return { current, start, finish, end: (reply, session) => replace(reply, session, null, 0) };
}
