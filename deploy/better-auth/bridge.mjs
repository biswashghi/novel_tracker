const issuer = "https://api.novel.bghimire.com/better-auth";
const resource = new URL(issuer).origin;
const callback = issuer + "/owner/complete";
const clientId = "novel-tracker-owner";
const scopes = ["openid", "profile", "email", "offline_access"];
const valid = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(v);
const check = (ok) => {
  if (!ok) throw Error("Invalid pilot request");
};

export async function registerClient(auth) {
  const { adapter } = await auth.$context;
  const where = [{ field: "clientId", value: clientId }];
  const client = await adapter.findOne({ model: "oauthClient", where });
  if (!client) {
    await adapter.create({
      model: "oauthClient",
      data: {
        clientId,
        name: "Novel Tracker owner pilot",
        skipConsent: true,
        requirePKCE: true,
        redirectUris: [callback],
        tokenEndpointAuthMethod: "none",
        scopes,
        grantTypes: ["authorization_code", "refresh_token"],
        responseTypes: ["code"],
        applicationType: "native",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  } else {
    check(
      client.requirePKCE &&
        !client.disabled &&
        client.tokenEndpointAuthMethod === "none" &&
        client.redirectUris.length === 1 &&
        client.redirectUris[0] === callback,
    );
  }
  const links = await adapter.findMany({ model: "oauthClientResource", where });
  if (!links.length)
    await adapter.create({
      model: "oauthClientResource",
      data: { clientId, resourceId: resource, createdAt: new Date() },
    });
  else check(links.length === 1 && links[0].resourceId === resource);
}

export function pilotBridge(auth) {
  const pending = new Map();
  const trim = () => {
    for (const [state, record] of pending) if (Date.now() >= record.expires) pending.delete(state);
  };
  setInterval(trim, 30000).unref();
  return {
    auth,
    reset() {
      pending.clear();
    },
    parse(input) {
      const state = input.get("state"),
        nonce = input.get("nonce"),
        challenge = input.get("challenge");
      check(valid(state) && valid(nonce) && valid(challenge) && challenge.length === 43);
      return { state, nonce, challenge };
    },
    async authorize(flow, cookie) {
      const { state, nonce, challenge } = flow.pilot;
      const query = new URLSearchParams({
        client_id: clientId,
        resource,
        redirect_uri: callback,
        response_type: "code",
        state,
        nonce,
        scope: scopes.join(" "),
        code_challenge_method: "S256",
        code_challenge: challenge,
      });
      const result = await auth.handler(
        new Request(issuer + "/oauth2/authorize?" + query, { headers: { cookie, accept: "text/html" } }),
      );
      const target = new URL(result.headers.get("location") || "/", issuer);
      const code = target.searchParams.get("code");
      check(target.origin + target.pathname === callback && target.searchParams.get("state") === state && code);
      pending.set(state, { code, challenge, expires: Date.now() + 60000 });
    },
    async post(path, form, send) {
      trim();
      const json = (status, data) => send(status, JSON.stringify(data), { "Content-Type": "application/json" });
      if (path === "/better-auth/owner/claim") {
        const state = form.get("state");
        const record = pending.get(state);
        if (!record || record.challenge !== form.get("challenge")) return json(202, { waiting: true });
        pending.delete(state);
        return json(200, { code: record.code, state });
      }
      const grant = form.get("grant_type");
      check(form.get("client_id") === clientId);
      const data = new URLSearchParams({ grant_type: grant, client_id: clientId, resource });
      if (grant === "authorization_code") {
        check(form.get("redirect_uri") === callback && form.get("code") && valid(form.get("code_verifier")));
        for (const k of ["code", "code_verifier", "redirect_uri"]) data.set(k, form.get(k));
      } else {
        check(grant === "refresh_token" && form.get("refresh_token"));
        data.set("refresh_token", form.get("refresh_token"));
      }
      const response = await auth.handler(new Request(issuer + "/oauth2/token", { method: "POST", body: data }));
      if (!response.ok) return json(response.status, { error: "grant_rejected" });
      return json(200, await response.json());
    },
  };
}
