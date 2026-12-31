import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { createLocalJWKSet, jwtVerify } from "jose";
import { HANDOFF } from "../../src/lib/sync-protocol.js";
import {
  origin,
  issuer,
  client,
  accessPolicy,
} from "../../server/handoff-policy.mjs";
import { authorize, callback, requestGrant } from "./bridge.mjs";
import { check, InvalidGrant, activate, closeSession } from "./grants.mjs";

const random = () => randomBytes(HANDOFF.verifierBytes).toString("base64url");

// The only way into this Better Auth plugin is through a verified, consumed
// invitation below. It is never routed by the HTTP server.
const authorized = new AsyncLocalStorage();
export const extensionPlugin = {
  id: "owner-extension",
  endpoints: {
    acceptOwner: createAuthEndpoint(
      "/internal/owner-session",
      { method: "POST" },
      async (ctx) => {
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
      },
    ),
  },
};

export function oauthSessions(auth, db, lookup) {
  async function grant(data, userId, sessionId, provider) {
    const response = await requestGrant(auth, data);
    if (!response.ok) {
      if (
        data.grant_type === "refresh_token" &&
        response.status === 400 &&
        (await response.json()).error === HANDOFF.expired
      )
        throw new InvalidGrant();
      throw Error("Issuer unavailable");
    }
    const tokens = await response.json();
    const keys = createLocalJWKSet(
      await (await auth.handler(new Request(issuer + "/jwks"))).json(),
    );
    const { payload } = await jwtVerify(
      tokens.access_token,
      keys,
      accessPolicy,
    );
    check(
      payload.sub === userId &&
        (await lookup(userId))?.provider === provider &&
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

  async function open({ sub, exp, provider, challenge, jti }, verifier) {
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
      if (!result.ok || !proof.session) throw Error("Session unavailable");
      const cookie = result.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .join("; ");
      const session = await auth.api.getSession({
        headers: new Headers({ cookie }),
      });
      check(session?.user.id === sub && session.session.id === proof.session);
      const code = await authorize(
        auth,
        { state: random(), nonce: random(), challenge },
        cookie,
      );
      const tokens = await grant(
        {
          grant_type: "authorization_code",
          redirect_uri: callback,
          code,
          code_verifier: verifier,
        },
        sub,
        proof.session,
        provider,
      );
      await activate(db, jti, proof.session, tokens);
      return tokens;
    } catch (error) {
      await closeSession(db, proof.session);
      throw error;
    }
  }

  return { open, grant };
}
