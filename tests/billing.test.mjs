import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CompactSign } from "jose";
import { verifyAppleJws } from "../server/apple-jws.js";
import { appleRow, deleteBillingData, lemonRow, readBillingConfig, summarize, verifyLemonSignature } from "../server/billing.js";
import { plusActive } from "../src/lib/plus.js";

const DAY = 24 * 60 * 60 * 1000;
const config = readBillingConfig({
  PLUS_LAUNCH_AT: "2027-01-01T00:00:00Z",
  LEMONSQUEEZY_API_KEY: "key", LEMONSQUEEZY_STORE_ID: "1", LEMONSQUEEZY_WEBHOOK_SECRET: "secret",
  LEMONSQUEEZY_VARIANT_MONTHLY: "11", LEMONSQUEEZY_VARIANT_ANNUAL: "12", LEMONSQUEEZY_VARIANT_LIFETIME: "13"
});
const launch = Date.parse("2027-01-01T00:00:00Z");

// An Apple-shaped chain (root, intermediate and leaf with Apple's marker
// extensions) under a throwaway root, so the real verification code runs.
function appleShapedChain({ leafOid = "1.2.840.113635.100.6.11.1" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "apple-chain-"));
  const run = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const conf = (name, body) => writeFileSync(path.join(dir, name), body);
  conf("ca.cnf", "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n");
  conf("int.cnf", "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n1.2.840.113635.100.6.2.1=ASN1:NULL\n");
  conf("leaf.cnf", `basicConstraints=critical,CA:FALSE\n${leafOid}=ASN1:NULL\n`);
  for (const name of ["root", "int", "leaf"]) run("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", `${name}.key`);
  run("req", "-new", "-key", "root.key", "-subj", "/CN=Test Root", "-out", "root.csr");
  run("x509", "-req", "-in", "root.csr", "-signkey", "root.key", "-days", "30", "-extfile", "ca.cnf", "-out", "root.pem");
  run("req", "-new", "-key", "int.key", "-subj", "/CN=Test WWDR", "-out", "int.csr");
  run("x509", "-req", "-in", "int.csr", "-CA", "root.pem", "-CAkey", "root.key", "-CAcreateserial", "-days", "30", "-extfile", "int.cnf", "-out", "int.pem");
  run("req", "-new", "-key", "leaf.key", "-subj", "/CN=Test Signing", "-out", "leaf.csr");
  run("x509", "-req", "-in", "leaf.csr", "-CA", "int.pem", "-CAkey", "int.key", "-CAcreateserial", "-days", "30", "-extfile", "leaf.cnf", "-out", "leaf.pem");
  const read = (name) => readFileSync(path.join(dir, name), "utf8");
  const chain = ["leaf.pem", "int.pem", "root.pem"].map((name) => new X509Certificate(read(name)));
  const key = createPrivateKey(read("leaf.key"));
  rmSync(dir, { recursive: true, force: true });
  return {
    rootFingerprint: createHash("sha256").update(chain[2].raw).digest("hex").toUpperCase(),
    sign: (payload, signingKey = key) => new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader({ alg: "ES256", x5c: chain.map((certificate) => certificate.raw.toString("base64")) })
      .sign(signingKey)
  };
}

test("an App Store signature is accepted only from a chain rooted at the pinned Apple root", async () => {
  const chain = appleShapedChain();
  const jws = await chain.sign({ productId: "app.noveltracker.plus.annual", signedDate: Date.now() });
  assert.equal((await verifyAppleJws(jws, { rootFingerprints: [chain.rootFingerprint] })).productId, "app.noveltracker.plus.annual");
  await assert.rejects(verifyAppleJws(jws), /not rooted at Apple/, "a self-made root is not Apple's");

  const stranger = createPrivateKey(execFileSync("openssl", ["ecparam", "-name", "prime256v1", "-genkey", "-noout"], { encoding: "utf8" }));
  const forged = await chain.sign({ productId: "x", signedDate: Date.now() }, stranger);
  await assert.rejects(verifyAppleJws(forged, { rootFingerprints: [chain.rootFingerprint] }), "signed by a key that isn't the leaf's");

  const other = appleShapedChain({ leafOid: "1.2.3.4" });
  await assert.rejects(verifyAppleJws(await other.sign({ signedDate: Date.now() }), { rootFingerprints: [other.rootFingerprint] }), /signing certificates/);
});

test("App Store transactions map refunds, grace periods and lifetime purchases", () => {
  const base = { originalTransactionId: "100", appAccountToken: "ABC", signedDate: 5, environment: "Production" };
  assert.equal(appleRow({ ...base, productId: "app.noveltracker.plus.annual", revocationDate: 9 }, { notificationType: "REFUND" }).status, "refunded");
  const grace = appleRow({ ...base, productId: "app.noveltracker.plus.monthly", expiresDate: 10 },
    { renewal: { gracePeriodExpiresDate: 99, autoRenewStatus: 1 }, notificationType: "DID_FAIL_TO_RENEW", subtype: "GRACE_PERIOD" });
  assert.deepEqual([grace.status, grace.expires_at.getTime(), grace.subject], ["grace", 99, "abc"]);
  const lifetime = appleRow({ ...base, productId: "app.noveltracker.plus.lifetime" });
  assert.deepEqual([lifetime.status, lifetime.expires_at, lifetime.will_renew], ["active", null, false]);
  assert.equal(appleRow({ ...base, productId: "com.other.app" }), null);
});

test("Plus is active for an unexpired, entitled purchase; a lifetime wins and test purchases need test mode", () => {
  const now = launch + DAY;
  const row = (fields) => ({ source: "web", status: "active", environment: "production", product: "plus_annual", expires_at: new Date(now + DAY), will_renew: true, customer_id: "7", ...fields });
  assert.equal(summarize([row({ expires_at: new Date(now - 1) })], config, now).plus.active, false, "expired");
  assert.equal(summarize([row({ status: "refunded" })], config, now).plus.active, false, "refunded");
  assert.equal(summarize([row({ status: "cancelled" })], config, now).plus.active, true, "cancelled runs to its end");
  assert.equal(summarize([row({ environment: "test" })], config, now).plus.active, false, "test-mode purchase in production");
  assert.equal(summarize([row({}), row({ source: "app_store", product: "plus_lifetime", expires_at: null })], config, now).plus.product, "plus_lifetime");
});

test("the founding lifetime offer and purchases open at launch and the offer closes after its window", () => {
  assert.deepEqual(summarize([], config, launch - 1).purchase, { web: false, appStore: false });
  assert.ok(summarize([], config, launch).offers.lifetimeUntil);
  assert.equal(summarize([], config, launch + 61 * DAY).offers.lifetimeUntil, null);
});

test("Lemon Squeezy webhooks need the store's signature and map to entitlements", () => {
  const raw = Buffer.from('{"meta":{}}');
  const signature = createHmac("sha256", "secret").update(raw).digest("hex");
  assert.equal(verifyLemonSignature(raw, signature, "secret"), true);
  assert.equal(verifyLemonSignature(Buffer.from('{"meta":{"x":1}}'), signature, "secret"), false);
  assert.equal(verifyLemonSignature(raw, "nope", "secret"), false);

  const subscription = (fields, eventName = "subscription_updated") => lemonRow({
    meta: { event_name: eventName, custom_data: { subject: "reader" } },
    data: { type: "subscriptions", id: "55", attributes: { variant_id: 12, status: "active", renews_at: "2027-03-01T00:00:00Z", customer_id: 7, updated_at: "2027-02-01T00:00:00Z", ...fields } }
  }, config);
  assert.deepEqual([subscription({}).status, subscription({}).product, subscription({}).external_id], ["active", "plus_annual", "subscription:55"]);
  const cancelled = subscription({ status: "cancelled", cancelled: true, ends_at: "2027-02-20T00:00:00Z" });
  assert.deepEqual([cancelled.status, cancelled.will_renew, cancelled.expires_at.toISOString()], ["cancelled", false, "2027-02-20T00:00:00.000Z"]);
  assert.equal(subscription({ variant_id: 999 }), null, "another product in the store");
  const refund = lemonRow({ meta: { event_name: "order_refunded", custom_data: { subject: "reader" } },
    data: { type: "orders", id: "9", attributes: { status: "refunded", refunded: true, first_order_item: { variant_id: 13 } } } }, config);
  assert.deepEqual([refund.status, refund.product], ["refunded", "plus_lifetime"]);
});

test("deleting an account cancels a renewing web subscription before dropping its rows", async () => {
  const calls = [];
  const db = {
    async query(sql) {
      calls.push(sql.split(" ")[0]);
      return { rows: [
        { source: "web", external_id: "subscription:55", will_renew: true },
        { source: "app_store", external_id: "100", will_renew: true }
      ] };
    }
  };
  const fetchImpl = async (url, options) => {
    calls.push(`${options.method} ${new URL(url).pathname}`);
    return { ok: true, status: 204 };
  };
  const result = await deleteBillingData(db, "reader", config, fetchImpl);
  assert.deepEqual(calls, ["SELECT", "DELETE /v1/subscriptions/55", "DELETE"]);
  assert.equal(result.appStoreSubscription, true, "the reader is told to cancel Apple's themselves");
});

test("a cached entitlement keeps Plus for a week offline past its expiry", () => {
  const expires = Date.parse("2027-02-01T00:00:00Z");
  const cache = { plus: { active: true, expiresAt: new Date(expires).toISOString() } };
  assert.equal(plusActive(cache, expires + 6 * DAY), true);
  assert.equal(plusActive(cache, expires + 8 * DAY), false);
  assert.equal(plusActive({ plus: { active: true, expiresAt: null } }, expires * 2), true, "lifetime");
});

test("Lemon Squeezy variants are matched to plans by their billing terms, not their names", async () => {
  const { classifyVariants } = await import("../scripts/billing-setup.mjs");
  const variant = (id, attributes) => ({ id, attributes: { status: "published", ...attributes } });
  assert.deepEqual(classifyVariants([
    variant("1", { is_subscription: true, interval: "year" }),
    variant("2", { is_subscription: false }),
    variant("3", { is_subscription: true, interval: "month" }),
    variant("4", { is_subscription: true, interval: "week", status: "draft" })
  ]), { annual: "1", lifetime: "2", monthly: "3" });
});
