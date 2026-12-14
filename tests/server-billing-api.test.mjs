import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

// Plus billing against the live stack (`make staging-test` sets the test-only
// billing values in compose.staging.yml). Skips without a stack unless
// NOVEL_TRACKER_REQUIRE_STACK=1, like the sync suite.

const API_URL = process.env.NOVEL_TRACKER_API_URL || "http://localhost:8792";
const REALM_URL = process.env.NOVEL_TRACKER_REALM_URL || "http://localhost:8793/realms/novel-tracker";
const WEBHOOK_SECRET = "staging-webhook-secret";
const RUN_ID = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function call(path, { token, platform = "integration", raw, signature, ...options } = {}) {
  const response = await fetch(API_URL + path, {
    ...options,
    body: raw ?? options.body,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(signature ? { "x-signature": signature } : {}),
      "x-novel-tracker-api-version": "1",
      "x-novel-tracker-client-version": "1.0.2-integration",
      "x-novel-tracker-client-platform": platform
    },
    signal: AbortSignal.timeout(30_000)
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function token() {
  const response = await fetch(`${REALM_URL}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "password", client_id: "novel-tracker-extension", scope: "openid", username: "e2e-tester", password: "novel-tracker-e2e-password" })
  });
  return (await response.json()).access_token;
}

function webhook(eventName, data, subject) {
  const raw = JSON.stringify({ meta: { event_name: eventName, test_mode: true, custom_data: { subject } }, data });
  return { method: "POST", raw, signature: createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex") };
}

const up = await fetch(`${API_URL}/ready`, { signal: AbortSignal.timeout(3_000) }).then((response) => response.ok, () => false);

if (!up) {
  test("billing API integration prerequisites", { skip: process.env.NOVEL_TRACKER_REQUIRE_STACK !== "1" }, () => {
    assert.fail("local e2e stack is required but unavailable");
  });
} else {
  test("a signed web subscription unlocks Plus once, and its refund locks it again", async () => {
    const access = await token();
    const subject = JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString()).sub;
    const status = async () => (await call("/v1/account/entitlements", { token: access })).body.plus;
    const subscription = { type: "subscriptions", id: RUN_ID, attributes: {
      variant_id: 1002, status: "active", renews_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      customer_id: 7, updated_at: new Date().toISOString()
    } };

    const forged = webhook("subscription_created", subscription, subject);
    assert.equal((await call("/v1/billing/lemonsqueezy", { ...forged, signature: "0".repeat(64) })).status, 401);
    assert.equal((await status()).active, false);

    const created = webhook("subscription_created", subscription, subject);
    assert.equal((await call("/v1/billing/lemonsqueezy", created)).status, 200);
    assert.equal((await call("/v1/billing/lemonsqueezy", created)).body.duplicate, true);
    assert.deepEqual(await status(), { active: true, product: "plus_annual", source: "web", expiresAt: new Date(subscription.attributes.renews_at).toISOString(), willRenew: true, manageable: true });

    const refunded = webhook("subscription_payment_refunded", { type: "subscription-invoices", id: `${RUN_ID}1`, attributes: { subscription_id: RUN_ID, updated_at: new Date().toISOString() } }, subject);
    assert.equal((await call("/v1/billing/lemonsqueezy", refunded)).status, 200);
    assert.equal((await status()).active, false);
  });

  test("Safari builds and an ended founding offer cannot open a web checkout, and a bad Apple transaction is refused", async () => {
    const access = await token();
    const checkout = (plan, platform) => call("/v1/account/checkout", { token: access, platform, method: "POST", body: JSON.stringify({ plan }) });
    assert.equal((await checkout("annual", "safari-ios-app")).status, 403);
    assert.equal((await checkout("lifetime", "chrome")).status, 410);
    assert.equal((await call("/v1/account/entitlements/apple", { token: access, method: "POST", body: JSON.stringify({ signedTransaction: "a.b.c" }) })).status, 400);
    assert.equal((await call("/v1/billing/app-store", { method: "POST", raw: JSON.stringify({ signedPayload: "a.b.c" }) })).status, 400);
  });
}
