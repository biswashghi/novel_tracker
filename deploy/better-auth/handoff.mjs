import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { createLocalJWKSet, importSPKI, jwtVerify } from "jose";
import { approvedBindings, bindingFor, supportsHandoff } from "../../server/sync-rollout.mjs";
import { pilotBridge } from "./bridge.mjs";

const origin = "https://api.novel.bghimire.com";
const issuer = origin + "/better-auth";
const path = "/better-auth/extension/";
const client = "novel-tracker-owner";
const maxBody = 8192;
const digest = (v, encoding = "hex") => createHash("sha256").update(v).digest(encoding);
const random = () => randomBytes(32).toString("base64url");
function check(ok) {
  if (!ok) throw Error("Enrollment refused");
}

// The only way into this Better Auth plugin is through a verified, consumed
// invitation below. It is never routed by the HTTP server.
const authorized = new AsyncLocalStorage();
export const extensionPlugin = {
  id: "owner-extension",
  endpoints: {
    acceptOwner: createAuthEndpoint("/internal/owner-session", { method: "POST" }, async (ctx) => {
      const proof = authorized.getStore();
      check(proof && !proof.used && proof.exp > Date.now() / 1000);
      proof.used = true;
      const adapter = ctx.context.internalAdapter;
      const user = await adapter.findUserById(proof.sub);
      check(user?.emailVerified && user.id === proof.sub);
      const session = await adapter.createSession(user.id);
      proof.session = session.id;
      await setSessionCookie(ctx, { user, session });
      return ctx.json({ ok: true });
    }),
  },
};

export async function extensionHandoff(auth, db, config) {
  check(config && !config.signer);
  const approved = approvedBindings(config);
  const key = await importSPKI(config.verify, "ES256");
  const bridge = pilotBridge(auth);
  await db.query(`CREATE TABLE IF NOT EXISTS ba.extension_handoff(
    jti text PRIMARY KEY, expires timestamptz NOT NULL, session_id text UNIQUE,
    refresh_hash text UNIQUE, provider text NOT NULL CHECK (provider IN ('google','apple'))
  )`);

  async function grant(data, userId, sessionId, provider) {
    const response = await bridge.post(
      "/better-auth/owner/token",
      new URLSearchParams({ ...data, client_id: client }),
      (status, body) => ({ status, body }),
    );
    check(response.status === 200);
    const tokens = JSON.parse(response.body);
    const keys = createLocalJWKSet(await (await auth.handler(new Request(issuer + "/jwks"))).json());
    const { payload } = await jwtVerify(tokens.access_token, keys, {
      issuer,
      audience: origin,
      algorithms: ["RS256"],
      typ: "at+jwt",
      maxTokenAge: "5m",
    });
    check(
      payload.sub === userId &&
        approved(userId)?.provider === provider &&
        payload.sid === sessionId &&
        payload.client_id === client &&
        tokens.refresh_token &&
        tokens.refresh_token !== data.refresh_token,
    );
    return {
      provider,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    };
  }

  async function closeSession(session) {
    if (!session) return;
    await db.query(
      `WITH revoked AS (UPDATE ba."oauthRefreshToken" SET revoked=now()
      WHERE "sessionId"=$1 AND "clientId"=$2 AND revoked IS NULL)
      UPDATE ba.session SET "expiresAt"=now() WHERE id=$1`,
      [session, client],
    );
  }

  async function exchange(form, clientInfo) {
    const verifier = form.get("code_verifier");
    check(typeof verifier === "string" && /^[\w-]{43}$/.test(verifier));
    const { payload } = await jwtVerify(form.get("ticket"), key, {
      issuer: origin,
      audience: issuer + "/extension/exchange",
      algorithms: ["ES256"],
      typ: "nt-sync-exchange+jwt",
      maxTokenAge: "45s",
      requiredClaims: ["exp", "iat", "sub", "jti"],
    });
    const { sub, provider, jti, exp } = payload;
    check(payload.version === clientInfo.version && payload.platform === clientInfo.platform);
    const binding = approved(sub);
    check(
      binding &&
        binding.provider === provider &&
        payload.challenge === digest(verifier, "base64url") &&
        payload.client_id === client,
    );
    const { rows } = await db.query(
      `SELECT a."accountId" upstream FROM ba.account a JOIN ba."user" u ON u.id=a."userId"
      WHERE u.id=$1 AND u."emailVerified" AND a."providerId"=$2
        AND (SELECT count(*) FROM ba.account b WHERE b."userId"=u.id)=1`,
      [sub, provider],
    );
    check(
      rows.length === 1 &&
        digest(rows[0].upstream) === payload.binding &&
        bindingFor({ subject: sub, provider, upstream: rows[0].upstream }).pin === binding.pin,
    );
    const consumed = await db.query(
      `INSERT INTO ba.extension_handoff(jti,expires,provider)
      VALUES($1,to_timestamp($2),$3) ON CONFLICT DO NOTHING`,
      [jti, exp, provider],
    );
    check(consumed.rowCount === 1);
    const proof = { sub, exp };
    try {
      const result = await authorized.run(proof, () =>
        auth.handler(
          new Request(issuer + "/internal/owner-session", {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: "{}",
          }),
        ),
      );
      check(result.ok && proof.session);
      const cookie = result.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .join("; ");
      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      check(session?.user.id === sub && session.session.id === proof.session);
      const state = random(),
        challenge = payload.challenge;
      await bridge.authorize({ pilot: { state, nonce: random(), challenge } }, cookie);
      const claim = await bridge.post(
        "/better-auth/owner/claim",
        new URLSearchParams({ state, challenge }),
        (status, body) => ({ status, ...JSON.parse(body) }),
      );
      check(claim.status === 200 && claim.state === state);
      const tokens = await grant(
        {
          grant_type: "authorization_code",
          redirect_uri: issuer + "/owner/complete",
          code: claim.code,
          code_verifier: verifier,
        },
        sub,
        proof.session,
        provider,
      );
      const saved = await db.query(
        `UPDATE ba.extension_handoff SET session_id=$2,refresh_hash=$3
        WHERE jti=$1 AND expires>now() AND session_id IS NULL`,
        [jti, proof.session, digest(tokens.refresh_token)],
      );
      check(saved.rowCount === 1);
      return tokens;
    } catch (error) {
      await closeSession(proof.session);
      throw error;
    }
  }

  async function rotateOrEnd(form, end) {
    const token = form.get("refresh_token");
    check(token && token.length < maxBody);
    const old = digest(token);
    const { rows } = await db.query(
      `SELECT h.session_id,h.provider,s."userId" AS subject, a."accountId" AS upstream FROM ba.extension_handoff h
      JOIN ba.session s ON s.id=h.session_id
      JOIN ba.account a ON a."userId"=s."userId" AND a."providerId"=h.provider
      WHERE h.refresh_hash=$1 AND s."expiresAt">now()`,
      [old],
    );
    check(rows.length === 1);
    const { session_id: id, provider, subject } = rows[0];

    if (end) {
      await closeSession(id);
      await db.query("UPDATE ba.extension_handoff SET refresh_hash=NULL WHERE session_id=$1", [id]);
      return { ok: true };
    }
    const binding = approved(subject);
    check(
      binding &&
        binding.provider === provider &&
        binding.pin === bindingFor({ subject, provider, upstream: rows[0].upstream }).pin,
    );
    const tokens = await grant({ grant_type: "refresh_token", refresh_token: token }, subject, id, provider);
    const updated = await db.query(
      "UPDATE ba.extension_handoff SET refresh_hash=$1 WHERE refresh_hash=$2 AND session_id=$3",
      [digest(tokens.refresh_token), old, id],
    );
    check(updated.rowCount === 1);
    return tokens;
  }

  const handlers = new Map([
    ["exchange", exchange],
    ["refresh", (form) => rotateOrEnd(form, false)],
    ["end", (form) => rotateOrEnd(form, true)],
  ]);
  return async (req, reply) => {
    if (!req.url.startsWith(path)) return false;
    const action = req.url.slice(path.length);
    try {
      const version = req.headers["x-novel-tracker-client-version"];
      const platform = req.headers["x-novel-tracker-client-platform"];
      check(
        handlers.has(action) &&
          req.method === "POST" &&
          req.headers["content-type"]?.split(";")[0] === "application/x-www-form-urlencoded" &&
          req.headers["x-novel-tracker-api-version"] === "1" &&
          version &&
          platform,
      );
      if (action === "exchange") check(supportsHandoff(version, platform));
      let data = "";
      for await (const part of req) {
        data += part;
        check(data.length <= maxBody);
      }
      const form = new URLSearchParams(data);
      check(form.get("client_id") === client);
      const result = await handlers.get(action)(form, { version, platform });
      reply(200, JSON.stringify(result));
    } catch {
      reply(403, JSON.stringify({ error: "unavailable" }));
    }
    return true;
  };
}
