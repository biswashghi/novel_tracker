import {
  issuer,
  client as clientId,
  origin as resource,
} from "../../server/handoff-policy.mjs";
export const callback = issuer + "/owner/complete";
const scopes = ["openid", "profile", "email", "offline_access"];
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

// The code stays inside the verified exchange request.
export async function authorize(auth, { state, nonce, challenge }, cookie) {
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
    new Request(issuer + "/oauth2/authorize?" + query, {
      headers: { cookie, accept: "text/html" },
    }),
  );
  const target = new URL(result.headers.get("location") || "/", issuer);
  const code = target.searchParams.get("code");
  check(
    target.origin + target.pathname === callback &&
      target.searchParams.get("state") === state &&
      code,
  );
  return code;
}

export async function requestGrant(auth, fields) {
  const body = new URLSearchParams({
    ...fields,
    client_id: clientId,
    resource,
  });
  return auth.handler(
    new Request(issuer + "/oauth2/token", { method: "POST", body }),
  );
}
