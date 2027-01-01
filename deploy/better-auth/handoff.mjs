import { errors, importSPKI, jwtVerify } from "jose";
import { HANDOFF, isVerifier } from "../../src/lib/sync-protocol.js";
import {
  API_CLIENT_VERSION_HEADER,
  API_CLIENT_PLATFORM_HEADER,
} from "../../src/lib/api-version.js";
import {
  allImported,
  bindingFor,
  supportsHandoff,
  digest,
} from "../../server/sync-rollout.mjs";
import {
  origin,
  exchangeAudience,
  retirementAudience,
  appleAudience,
  directoryAudience,
  directoryType,
  kindleAudience,
  kindleType,
  client,
  maxFormBytes,
  ticketSeconds,
} from "../../server/handoff-policy.mjs";
import {
  Refused,
  InvalidGrant,
  check,
  consume,
  useGrant,
  retire,
} from "./grants.mjs";
import { identityDirectory } from "./directory.mjs";
import { oauthSessions } from "./issuer.mjs";
import { versionedRoutes, versionMatches } from "./versions.mjs";
export { extensionPlugin } from "./issuer.mjs";

const path = HANDOFF.path + HANDOFF.extension;

async function readForm(req) {
  check(
    req.method === "POST" &&
      req.headers["content-type"]?.split(";")[0] ===
        "application/x-www-form-urlencoded",
  );
  let data = "";
  for await (const part of req) {
    data += part;
    check(Buffer.byteLength(data) <= maxFormBytes);
  }
  const form = new URLSearchParams(data);
  check(form.get("client_id") === client);
  return form;
}

async function verifyProof(form, key, audience, typ) {
  const ticket = form.get("ticket");
  check(ticket);
  const { payload } = await jwtVerify(ticket, key, {
    issuer: origin,
    audience,
    algorithms: ["ES256"],
    typ,
    maxTokenAge: ticketSeconds,
    requiredClaims: ["exp", "iat", "sub", "jti"],
  });
  return payload;
}

// A refresh holds its row lock while the issuer uses other connections. Give
// those locks their own pool, or simultaneous refreshes wait on each other.
export async function extensionHandoff(auth, db, config, login, locks = db) {
  check(config && !config.signer);
  const key = await importSPKI(config.verify, "ES256");
  const directory = identityDirectory(db, config);
  const sessions = oauthSessions(auth, db, directory.bySubject);

  async function identity(form) {
    check(config.directory && config.writes);
    const { sub, sid, revision, purpose } = await verifyProof(form, key, directoryAudience, directoryType);
    check(revision === config.revision);
    if (purpose === "enrollment") {
      check(config.enrollment && allImported(config) && !sid);
      const entry = await directory.bySubject(sub);
      // The API still verifies the live legacy session and exact provider
      // link before it will sign a ticket. This result cannot authorize sync.
      if (!entry || entry.local) return { ok: true, eligible: false };
      return { ok: true, eligible: true, provider: entry.provider, pin: entry.pin };
    }
    check(!purpose && sid && typeof sid === "string");
    const entry = await directory.bySubject(sub, sid);
    if (!entry) return { ok: true, active: false };
    const { provider, local, pin, appleToken } = entry;
    return { ok: true, active: true, provider, local, pin, appleToken };
  }

  async function kindle(form, { platform, version }) {
    check(platform === "kindle" && config.directory && allImported(config) && config.writes);
    const proof = await verifyProof(form, key, kindleAudience, kindleType);
    check(proof.revision === config.revision);
    if (proof.action === "active") return { ok: true, active: Boolean(await directory.bySubject(proof.sub)) };
    check(config.enrollment && login);
    return { ok: true, ...await login.kindle(proof, version) };
  }

  async function exchange(form, { version, platform }) {
    check(config.enrollment && supportsHandoff(version, platform, config));
    const verifier = form.get("code_verifier");
    check(isVerifier(verifier));
    const payload = await verifyProof(
      form,
      key,
      exchangeAudience,
      "nt-sync-exchange+jwt",
    );
    const { sub, provider } = payload;
    const binding = await directory.bySubject(sub);
    check(
      binding && !binding.local &&
        binding.provider === provider &&
        payload.version === version &&
        payload.platform === platform &&
        payload.challenge === digest(verifier, "base64url") &&
        payload.client_id === client,
    );
    await consume(
      db,
      payload,
      (upstream) =>
        digest(upstream) === payload.binding &&
        bindingFor({ subject: sub, provider, upstream }).pin === binding.pin,
    );
    return sessions.open(payload, verifier);
  }

  async function rotate(form, end) {
    const token = form.get("refresh_token");
    check(token);
    if (end) return useGrant(locks, token);
    if (!config.writes) throw Error("Verification paused");
    return useGrant(
      locks,
      token,
      async ({ subject, provider, upstream, session_id }) => {
        const binding = await directory.bySubject(subject);
        check(
          binding?.provider === provider &&
            binding.pin === bindingFor({ subject, provider, upstream }).pin,
        );
        return sessions.grant(
          { grant_type: "refresh_token", refresh_token: token },
          subject,
          session_id,
          provider,
        );
      },
      db,
    );
  }

  async function remove(form) {
    const { sub } = await verifyProof(
      form,
      key,
      retirementAudience,
      "nt-sync-retire+jwt",
    );
    check(/^[a-f0-9]{64}$/.test(sub));
    return retire(db, sub, directory.reserved);
  }

  async function revokeApple(form) {
    const { sub } = await verifyProof(form, key, appleAudience, "nt-apple-revoke+jwt");
    check(login);
    return login.revokeApple(sub);
  }

  const v1 = {
    "login-start": (form, info) => login ? login.start(form, info) : { available: false },
    login: (form, info) => { check(login); return login.redeem(form, info, sessions); },
    exchange,
    refresh: (form) => rotate(form, false),
    end: (form) => rotate(form, true),
  };
  const routes = versionedRoutes({ v1 }, { identity, kindle, "revoke-apple": revokeApple, retire: remove });
  return async (req, reply) => {
    const route = routes.get(req.url);
    if (!route && !req.url.startsWith(path)) return false;
    try {
      const version = req.headers[API_CLIENT_VERSION_HEADER];
      const platform = req.headers[API_CLIENT_PLATFORM_HEADER];
      check(route && versionMatches(route, req.headers) && version && platform);
      const result = await route.handle(await readForm(req), {
        version,
        platform,
      });
      reply(200, JSON.stringify(result));
    } catch (error) {
      const refused =
        error instanceof Refused || error instanceof errors.JOSEError;
      const expired = route?.action === "refresh" && error instanceof InvalidGrant;
      reply(
        refused ? 403 : 503,
        JSON.stringify({ error: expired ? HANDOFF.expired : "unavailable" }),
      );
    }
    return true;
  };
}
