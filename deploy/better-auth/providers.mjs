import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { getOAuthCallbackPath } from "better-auth/oauth2";

// Public registrations. A different registration could change account ownership.
export const registrations = {
  google: "887650684805-j4mp0eau7kfhqa5bjvpr7jfjnkt70rke.apps.googleusercontent.com",
  apple: "app.noveltracker.signin"
};

export function socialProviders(directory = "/run/providers") {
  return Object.fromEntries(Object.entries(registrations).map(([id, clientId]) => [id, () => ({
    clientId,
    disableSignUp: true,
    disableImplicitSignUp: true,
    // The host replaces the file atomically. Never snapshot the expiring JWT at startup.
    get clientSecret() {
      const data = JSON.parse(readFileSync(directory + "/" + id + ".json", "utf8"));
      if (data.clientId !== clientId || typeof data.clientSecret !== "string" ||
          data.clientSecret.trim().length < 12 || /\s/.test(data.clientSecret) ||
          (id === "apple" && (!Number.isSafeInteger(data.exp) || data.exp * 1000 <= Date.now() + 60000))) {
        throw Error("Invalid or expired provider credential");
      }
      return data.clientSecret;
    }
  })]));
}

// Exercise the actual configured providers without making network calls or storing OAuth state.
export async function checkProviders(ctx, issuer) {
  for (const [id, clientId] of Object.entries(registrations)) {
    const provider = ctx.socialProviders.find(p => p.id === id);
    if (!provider?.options.disableSignUp || !provider.disableImplicitSignUp ||
        !Object.getOwnPropertyDescriptor(provider.options, "clientSecret")?.get) {
      throw Error("Provider safeguards missing");
    }
    const url = await provider.createAuthorizationURL({
      state: randomBytes(32).toString("hex"),
      codeVerifier: randomBytes(32).toString("hex"),
      redirectURI: ctx.baseURL + getOAuthCallbackPath(provider)
    });
    const params = url.searchParams;
    if (params.get("client_id") !== clientId || params.has("client_secret") ||
        params.get("redirect_uri") !== issuer + "/callback/" + id ||
        (id === "apple" && (url.origin !== "https://appleid.apple.com" || params.get("response_mode") !== "form_post")) ||
        (id === "google" && (url.origin !== "https://accounts.google.com" || params.get("code_challenge_method") !== "S256"))) {
      throw Error("Unexpected provider parameters");
    }
  }
}
