// Local transport for signed provider fixtures. No provider network calls.
import { generateKeyPair, SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { interactiveLogin } from "../login.mjs";
import { registrations } from "../providers.mjs";
import { issuer } from "../../../server/handoff-policy.mjs";

export const testProviders = Object.fromEntries(Object.entries(registrations).map(([id, clientId]) =>
  [id, {clientId, clientSecret:"disposable-credential", disableImplicitSignUp:true, disableSignUp:true}]));

export async function loginFixture(auth, db, config, secret, entries) {
  const codes = new Map();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const providers = (await auth.$context).socialProviders.map(adapter => ({
    ...adapter,
    idToken: { ...adapter.idToken, jwks: async () => publicKey },
    async validateAuthorizationCode({ code, redirectURI }) {
      const { nonce, provider, outside } = codes.get(code);
      codes.delete(code);
      assert.equal(redirectURI, issuer + "/callback/" + provider);
      assert.equal(adapter.id, provider);
      const entry = entries.find(e => e.provider === provider);
      const idToken = await new SignJWT({ nonce, email:entry.email, email_verified:true }).setProtectedHeader({ alg:"RS256" })
        .setIssuer([adapter.idToken.issuer].flat()[0]).setAudience(registrations[provider])
        .setSubject(outside ? "not-approved" : entry.upstream).setIssuedAt().setExpirationTime("2m").sign(privateKey);
      return { idToken, refreshToken: "fixture-apple-revocation" };
    }
  }));
  let revoked = 0;
  const login = interactiveLogin({ db, config, providers, secret,
    send: async (url, init) => {
      assert.equal(url, "https://appleid.apple.com/auth/revoke");
      assert.equal(init.body.get("token"), "fixture-apple-revocation");
      revoked++;
      return new Response("");
    }
  });
  const host = "http://127.0.0.1:18894";
  async function authorize(value, outside = false) {
    const request = new URL(value);
    assert.equal(request.origin + request.pathname, issuer + "/authorize");
    const begin = await fetch(host + request.pathname + request.search, {redirect:"manual"});
    assert.equal(begin.status, 303);
    const location = new URL(begin.headers.get("location"));
    const params = location.searchParams;
    const provider = location.hostname === "appleid.apple.com" ? "apple" : "google";
    assert.equal(params.get("redirect_uri"), issuer + "/callback/" + provider);
    assert.ok(params.get("nonce"));
    const code = randomUUID();
    codes.set(code, { provider, nonce:params.get("nonce"), outside });
    const fields = new URLSearchParams({state:params.get("state"), code});
    const cookie = begin.headers.get("set-cookie").split(";")[0];
    const post = provider === "apple";
    const finish = await fetch(host + "/better-auth/callback/" + provider + (post ? "" : "?" + fields), {
      redirect:"manual", headers:{cookie}, ...(post ? {method:"POST",body:fields} : {})
    });
    assert.equal(finish.status, 303);
    return finish.headers.get("location");
  }
  return { login, authorize, revoked: () => revoked };
}
