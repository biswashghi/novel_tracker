import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { getMigrations } from "better-auth/db/migration";
import { runMigrations } from "../../server/migrations.js";
import { HANDOFF } from "../../src/lib/sync-protocol.js";
import { origin, issuer, accessSeconds, refreshRetrySeconds, sessionSeconds } from "../../server/handoff-policy.mjs";
import { registerClient } from "./bridge.mjs";
import { extensionPlugin } from "./handoff.mjs";

export async function initializeIssuer(db, secret, socialProviders = {}) {
  const options = {
    baseURL: origin, socialProviders,
    basePath: HANDOFF.path,
    secret,
    database: db,
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: { useSecureCookies: true, cookiePrefix: "nt_ba" },
    account: { accountLinking: { enabled: false }, encryptOAuthTokens: true, updateAccountOnSignIn: false },
    emailAndPassword: { enabled: false },
    session: { expiresIn: sessionSeconds },
    plugins: [
      extensionPlugin,
      jwt({ jwt: { issuer }, jwks: { keyPairConfig: { alg: "RS256" } } }),
      oauthProvider({
        loginPage: "/disabled",
        consentPage: "/disabled",
        resources: [origin],
        scopes: ["openid", "profile", "email", "offline_access"],
        accessTokenExpiresIn: accessSeconds,
        refreshTokenExpiresIn: sessionSeconds,
        refreshTokenReuseInterval: refreshRetrySeconds,
        allowDynamicClientRegistration: false,
        enforcePerClientResources: true,
      }),
    ],
  };
  await (await getMigrations(options)).runMigrations();
  const auth = betterAuth(options);
  await runMigrations(db, new URL("./migrations/", import.meta.url));
  await registerClient(auth);
  return auth;
}
