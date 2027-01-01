import assert from "node:assert/strict";
import { createLocalJWKSet } from "jose";
import pg from "pg";
import { configuration } from "../../../server/sync-configuration.mjs";
import { digest, emailKey, importPlan, providerKey } from "../../../server/sync-rollout.mjs";
import { deleteSyncData } from "../../../server/delete-sync-data.js";
import { syncVerifier } from "../../../server/sync-access.js";
import { directoryReader, kindleIdentity, appleRevoker, retirementSender, drainRetirements } from "../../../server/sync-retirement.js";
import { apiClientHeaders } from "../../../src/lib/api-version.js";
import { HANDOFF, APPLE_PLATFORMS, SYNC_PLATFORMS } from "../../../src/lib/sync-protocol.js";
import { issuer } from "../../../server/handoff-policy.mjs";
import { importIdentities } from "../import.mjs";
import { retire } from "../grants.mjs";
import { identityDirectory } from "../directory.mjs";
import { extensionHandoff } from "../handoff.mjs";
import { firefoxIdentity } from "./firefox.mjs";
import { exerciseKindle } from "./kindle.mjs";
import { loginFixture } from "./login.mjs";

export async function exerciseDirectory({ root, auth, db, admin, signer, manifest, extra, secret, jwks, useTransport }) {
  const google = { provider:"google", upstream:"new-google", email:"new-google@example.org" };
  const apple = { provider:"apple", upstream:"new-apple", email:"new-apple@example.org" };
  const returning = {...extra,subject:"returning-reader",upstream:"returning-google",email:"returning@example.org"};
  const settings = { ...manifest, directory:true, enrollmentPlatforms:SYNC_PLATFORMS,
    cohort:{mode:"imported-v1"}, registration:{legacyCreationStopped:true, reserved:[providerKey("apple","held"), providerKey("google",returning.upstream), emailKey(returning.email)]} };
  const config = configuration(settings);
  const directory = identityDirectory(db, config);
  // Old pilot rows require real import validation. They cannot be admitted
  // just because a matching provider row already exists in Better Auth.
  await db.query("DELETE FROM ba.imported_identities WHERE subject=$1",[extra.subject]);
  assert.equal(await directory.bySubject(extra.subject),null);
  assert.equal((await importIdentities(db,[extra])).existing,1);
  assert.equal(await directory.bySubject(extra.subject),null);
  await importIdentities(db,[extra],importPlan([extra]));
  assert.equal((await directory.bySubject(extra.subject)).id,extra.subject);
  const another = {...extra,subject:"third-reader",upstream:"third-google",email:"third@example.org"};
  await importIdentities(db,[another],importPlan([another]));
  assert.equal((await directory.bySubject(another.subject)).id,another.subject);
  await db.query('UPDATE ba.account SET "accountId"=$1 WHERE "userId"=$2',["changed-link",another.subject]);
  assert.equal(await directory.bySubject(another.subject),null);
  await assert.rejects(importIdentities(db,[another],importPlan([another])));
  await importIdentities(db,[returning],importPlan([returning]));
  await retire(db,digest(returning.subject),directory.reserved);
  assert.match((await directory.resolve("google", {...returning, verified:true})).id,/^ba-/);
  await assert.rejects(directory.resolve("apple", { upstream:"held", email:apple.email, verified:true }));
  await assert.rejects(directory.resolve("apple", { ...apple, verified:false }));
  await assert.rejects(directory.resolve("google", { upstream:"collision", email:extra.email, verified:true }));
  const [other] = ["google","apple"].filter(id => id !== extra.provider);
  await assert.rejects(directory.resolve(other, { upstream:"collision", email:extra.email, verified:true }), { provider:extra.provider });

  const fixture = await loginFixture(auth, db, config, secret, [extra, apple]);
  useTransport(fixture, await extensionHandoff(auth, db, config, fixture.login));
  await firefoxIdentity(root,fixture.authorize);
  const send = (url, init) => fetch("http://127.0.0.1:18894" + new URL(url).pathname, init);
  const api = { ...config, signer };
  const readIdentity = await directoryReader(api, "1.8.3", send);
  const kindle = await kindleIdentity(api, "1.8.3", send);
  const stale = await kindleIdentity({ ...api, revision:"stale" }, "1.8.3", send);
  assert.equal((await kindle(extra.subject, { action:"active" })).active, true);
  assert.equal((await kindle(another.subject, { action:"active" })).active, false);
  await assert.rejects(stale(extra.subject, { action:"active" }));
  const state = "s".repeat(43), verifier = "v".repeat(43);
  const { request: launch } = await kindle(state, { action:"start", provider:extra.provider,
    challenge:digest(verifier, "base64url") });
  const receipt = new URL(await fixture.authorize(issuer + "/authorize?request=" + launch));
  const redeem = { action:"redeem", provider:extra.provider, verifier, code:receipt.searchParams.get("code") };
  await assert.rejects(kindle("x".repeat(43), redeem));
  await assert.rejects(kindle(state, { ...redeem, verifier:"x".repeat(43) }));
  assert.deepEqual(await kindle(state, redeem), { ok:true, subject:extra.subject, email:extra.email });
  await assert.rejects(kindle(state, redeem));
  const lookup = sub => readIdentity(sub,{revision:config.revision,purpose:"enrollment"});
  assert.equal((await lookup(extra.subject)).eligible,true);
  assert.equal((await lookup(another.subject)).eligible,false);
  assert.equal((await lookup("unknown")).eligible,false);
  await assert.rejects(readIdentity(extra.subject,{purpose:"enrollment",revision:"stale"}));
  const verify = syncVerifier({ readIdentity, database:{ async query(sql) {
    assert.match(sql, /account_deletions/);
    assert.doesNotMatch(sql, /user_entity|federated_identity/);
    return { rows:[] };
  } } }, api, createLocalJWKSet(jwks));
  const request = { method:"GET", routeOptions:{url:"/v1/sync"} };
  const locks = new pg.Pool({ ...db.options, password:db.options.password, max:3 });
  for (const entry of [extra, google, apple]) {
    const provider = entry === google ? await loginFixture(auth, db, config, secret, [google]) : fixture;
    useTransport(provider, await extensionHandoff(auth, db, config, provider.login, locks));
    const info = { version:"1.8.3", platform:"firefox" };
    async function post(action, fields) {
      const response = await send(issuer + "/extension/" + action, { method:"POST",
        headers:{ ...apiClientHeaders(info), "content-type":"application/x-www-form-urlencoded" },
        body:new URLSearchParams({client_id:HANDOFF.client,...fields}) });
      assert.equal(response.status, 200, action);
      return response.json();
    }
    async function login(platform) {
      info.platform = platform;
      const redirect = platform === "firefox" ? "http://127.0.0.1/mozoauth2/test" : "noveltracker://oauth/callback";
      const code_verifier = "a".repeat(43);
      const start = await post("login-start", {provider:entry.provider, redirect_uri:redirect,
        state:"s".repeat(43), code_challenge:digest(code_verifier,"base64url")});
      const callback = await provider.authorize(issuer + "/authorize?request=" + start.request);
      assert.equal(callback.split("?")[0],redirect);
      const code = new URL(callback).searchParams.get("code");
      return post("login", { code, code_verifier });
    }
    let owner;
    for (const platform of APPLE_PLATFORMS) {
      const grant = await login(platform);
      const verified = await verify(grant.access_token,request);
      owner ??= verified.payload.sub;
      assert.equal(verified.payload.sub,owner);
      const refreshed = await post("refresh",{refresh_token:grant.refresh_token});
      assert.equal((await verify(refreshed.access_token,request)).payload.sub,owner);
      await post("end",{refresh_token:refreshed.refresh_token});
      await assert.rejects(verify(refreshed.access_token,request), /denied/);
    }
    const tokens = await login("firefox");
    const { payload } = await verify(tokens.access_token, request);
    assert.equal(payload.provider,entry.provider);
    assert.equal(payload.sub,owner);
    assert.equal(request.directoryIdentity.local, entry !== extra);
    if (entry === extra) assert.equal(payload.sub,extra.subject);
    else {
      assert.match(payload.sub,/^ba-/);
      assert.equal((await lookup(payload.sub)).eligible,false);
      assert.equal((await directory.resolve(entry.provider, entry)).id,payload.sub);
    }
    await exerciseKindle({ settings, signer, jwks, entry, provider, tokens, info });
    if (entry === apple) {
      await (await appleRevoker(api,info.version,send))(digest(payload.sub));
      assert.equal(fixture.revoked(),1);
    }
    // The first reply may be lost, or two contexts may refresh at once.
    await db.query(`UPDATE ba.session SET "expiresAt"=now()+interval '1 hour' WHERE id=$1`,[payload.sid]);
    const replies = await Promise.all(Array.from({length:8}, () => post("refresh", {refresh_token:tokens.refresh_token})));
    const [rotated] = replies;
    assert.equal(new Set(replies.map(reply => reply.refresh_token)).size,1);
    assert.equal((await db.query(`SELECT "expiresAt">now()+interval '29 days' ok FROM ba.session WHERE id=$1`,[payload.sid])).rows[0].ok,true);
    // A phone that lost the reply can come back much later, more than once.
    const age = () => db.query(`UPDATE ba."oauthRefreshToken" SET "rotationReplayExpiresAt"=now()-interval '2 days' WHERE "sessionId"=$1 AND revoked IS NOT NULL`,[payload.sid]);
    let recovered = rotated;
    for (let lost = 0; lost < 2; lost++) {
      await age();
      const again = await Promise.all([1,2].map(() => post("refresh", {refresh_token:tokens.refresh_token})));
      assert.equal(again[0].refresh_token,again[1].refresh_token);
      assert.notEqual(again[0].refresh_token,recovered.refresh_token);
      recovered = again[0];
      assert.equal((await verify(recovered.access_token, request)).payload.sub,payload.sub);
    }
    // A restart can hit after Better Auth rotated but before the handoff was saved.
    await db.query("UPDATE ba.extension_handoff SET refresh_hash=previous_hash,previous_hash=NULL WHERE session_id=$1",[payload.sid]);
    await age();
    recovered = await post("refresh", {refresh_token:tokens.refresh_token});
    // Once the client has used the newer token, the original is dead.
    recovered = await post("refresh", {refresh_token:recovered.refresh_token});
    const late = await send(issuer + "/extension/refresh", { method:"POST",
      headers:{ ...apiClientHeaders(info), "content-type":"application/x-www-form-urlencoded" },
      body:new URLSearchParams({client_id:HANDOFF.client,refresh_token:tokens.refresh_token}) });
    assert.deepEqual([late.status, (await late.json()).error],[403,HANDOFF.expired]);
    assert.equal((await verify(recovered.access_token, request)).payload.sub,payload.sub);
    assert.equal((await db.query(`SELECT 1 FROM ba."oauthRefreshToken" WHERE "sessionId"=$1`,[payload.sid])).rowCount,2);
    await db.query("INSERT INTO ba.disabled_subjects VALUES ($1)",[digest(payload.sub)]);
    await assert.rejects(verify(rotated.access_token, request), /denied/);
    await db.query("DELETE FROM ba.disabled_subjects WHERE subject_hash=$1",[digest(payload.sub)]);
    await post("end", {refresh_token:recovered.refresh_token});
    await assert.rejects(verify(rotated.access_token, request), /denied/);
    if (entry !== extra) {
      await deleteSyncData(admin,payload.sub,{localAccount:true,retireSync:true});
      assert.equal((await admin.query("SELECT 1 FROM sync_retirements")).rowCount,1);
      await drainRetirements(admin,await retirementSender(api,info.version,send));
      assert.equal(await directory.bySubject(payload.sub),null);
    }
  }
  await locks.end();
  console.log("Reviewed Safari, iOS and Firefox login, new Google and Apple registration, disable, refresh, logout, revocation and retirement passed");
}
