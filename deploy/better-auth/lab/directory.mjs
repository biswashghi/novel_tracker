import assert from "node:assert/strict";
import { createLocalJWKSet } from "jose";
import { configuration } from "../../../server/sync-configuration.mjs";
import { digest, importPlan, providerKey } from "../../../server/sync-rollout.mjs";
import { deleteSyncData } from "../../../server/delete-sync-data.js";
import { syncVerifier } from "../../../server/sync-access.js";
import { directoryReader, appleRevoker, retirementSender, drainRetirements } from "../../../server/sync-retirement.js";
import { apiClientHeaders } from "../../../src/lib/api-version.js";
import { HANDOFF } from "../../../src/lib/sync-protocol.js";
import { issuer } from "../../../server/handoff-policy.mjs";
import { identityDirectory } from "../directory.mjs";
import { extensionHandoff } from "../handoff.mjs";
import { loginFixture } from "./login.mjs";

export async function exerciseDirectory({ auth, db, admin, signer, manifest, extra, secret, jwks, useTransport }) {
  const apple = { provider:"apple", upstream:"new-apple", email:"new-apple@example.org" };
  const config = configuration({ ...manifest, directory:true, enrollmentPlatforms:["chrome","firefox"],
    cohort:importPlan([extra]), registration:{legacyCreationStopped:true, reserved:[providerKey("apple","held")]} });
  const directory = identityDirectory(db, config);
  await assert.rejects(directory.resolve("apple", { upstream:"held", email:apple.email, verified:true }));
  await assert.rejects(directory.resolve("apple", { ...apple, verified:false }));
  await assert.rejects(directory.resolve("google", { upstream:"collision", email:extra.email, verified:true }));
  const fixture = await loginFixture(auth, db, config, secret, [extra, apple]);
  useTransport(fixture, await extensionHandoff(auth, db, config, fixture.login));
  const send = (url, init) => fetch("http://127.0.0.1:18894" + new URL(url).pathname, init);
  const api = { ...config, signer };
  const readIdentity = await directoryReader(api, "1.8.3", send);
  const verify = syncVerifier({ readIdentity, database:{ async query(sql) {
    assert.match(sql, /account_deletions/);
    assert.doesNotMatch(sql, /user_entity|federated_identity/);
    return { rows:[] };
  } } }, api, createLocalJWKSet(jwks));
  const request = { method:"GET", routeOptions:{url:"/v1/sync"} };
  for (const entry of [extra, apple]) {
    const info = { version:"1.8.3", platform:"firefox" };
    async function post(action, fields) {
      const response = await send(issuer + "/extension/" + action, { method:"POST",
        headers:{ ...apiClientHeaders(info), "content-type":"application/x-www-form-urlencoded" },
        body:new URLSearchParams({client_id:HANDOFF.client,...fields}) });
      assert.equal(response.status, 200, action);
      return response.json();
    }
    const code_verifier = "a".repeat(43);
    const start = await post("login-start", {provider:entry.provider, redirect_uri:"http://127.0.0.1/mozoauth2/test",
      state:"s".repeat(43), code_challenge:digest(code_verifier,"base64url")});
    const callback = await fixture.authorize(issuer + "/authorize?request=" + start.request);
    const code = new URL(callback).searchParams.get("code");
    const tokens = await post("login", { code, code_verifier });
    const { payload } = await verify(tokens.access_token, request);
    assert.equal(payload.provider,entry.provider);
    assert.equal(request.directoryIdentity.local, entry === apple);
    if (entry === extra) assert.equal(payload.sub,extra.subject);
    else {
      assert.match(payload.sub,/^ba-/);
      assert.equal((await directory.resolve("apple", apple)).id,payload.sub);
      await (await appleRevoker(api,info.version,send))(digest(payload.sub));
      assert.equal(fixture.revoked(),1);
    }
    const rotated = await post("refresh", {refresh_token:tokens.refresh_token});
    assert.equal((await verify(rotated.access_token, request)).payload.sub,payload.sub);
    await db.query("INSERT INTO ba.disabled_subjects VALUES ($1)",[digest(payload.sub)]);
    await assert.rejects(verify(rotated.access_token, request), /denied/);
    await db.query("DELETE FROM ba.disabled_subjects WHERE subject_hash=$1",[digest(payload.sub)]);
    await post("end", {refresh_token:rotated.refresh_token});
    await assert.rejects(verify(rotated.access_token, request), /denied/);
    if (entry === apple) {
      await deleteSyncData(admin,payload.sub,{localAccount:true,retireSync:true});
      assert.equal((await admin.query("SELECT 1 FROM sync_retirements")).rowCount,1);
      await drainRetirements(admin,await retirementSender(api,info.version,send));
      assert.equal(await directory.bySubject(payload.sub),null);
    }
  }
  console.log("Reviewed Firefox login, new Apple registration, disable, refresh, logout, revocation and retirement passed");
}
