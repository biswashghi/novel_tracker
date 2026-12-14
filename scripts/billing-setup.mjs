// Connects the API to Lemon Squeezy, the merchant of record for web sales.
// Finds the store and the Novel Tracker Plus variants, registers the signed
// webhook, and prints the lines for the server's environment file.
//
//   LEMONSQUEEZY_API_KEY=… node scripts/billing-setup.mjs [--api=https://api.novel.bghimire.com] [--test-mode]
//
// The store and a product named "Novel Tracker Plus" with a monthly and a
// yearly subscription variant and a one-time "Founding supporter" variant
// must exist first (docs/plus.md); Lemon Squeezy's API cannot create products.

import { randomBytes } from "node:crypto";

const LEMON = "https://api.lemonsqueezy.com/v1";
const EVENTS = [
  "order_created", "order_refunded",
  "subscription_created", "subscription_updated", "subscription_cancelled", "subscription_resumed",
  "subscription_expired", "subscription_paused", "subscription_unpaused",
  "subscription_payment_success", "subscription_payment_failed", "subscription_payment_refunded"
];
const api = (process.argv.find((arg) => arg.startsWith("--api="))?.slice(6) || "https://api.novel.bghimire.com").replace(/\/$/, "");
const testMode = process.argv.includes("--test-mode");
const key = process.env.LEMONSQUEEZY_API_KEY;

async function lemon(path, { method = "GET", body } = {}) {
  const response = await fetch(LEMON + path, {
    method,
    headers: { accept: "application/vnd.api+json", "content-type": "application/vnd.api+json", authorization: `Bearer ${key}` },
    body: body && JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

/** Monthly and yearly subscriptions and the one-time lifetime, from the variants' own billing terms. */
export function classifyVariants(variants) {
  const found = {};
  for (const variant of variants) {
    const { is_subscription: subscription, interval, status } = variant.attributes;
    if (status === "draft") continue;
    const plan = subscription ? { month: "monthly", year: "annual" }[interval] : "lifetime";
    if (plan && !found[plan]) found[plan] = variant.id;
  }
  return found;
}

async function main() {
  if (!key) throw new Error("LEMONSQUEEZY_API_KEY is required");
  const stores = (await lemon("/stores")).data;
  const store = stores.find((item) => item.id === process.env.LEMONSQUEEZY_STORE_ID) || (stores.length === 1 ? stores[0] : null);
  if (!store) throw new Error(`Set LEMONSQUEEZY_STORE_ID to one of: ${stores.map((item) => `${item.id} (${item.attributes.name})`).join(", ")}`);

  const products = (await lemon(`/products?filter[store_id]=${store.id}`)).data.filter((item) => /novel tracker plus/i.test(item.attributes.name));
  if (!products.length) throw new Error(`No product named "Novel Tracker Plus" in ${store.attributes.name}`);
  const variants = [];
  for (const product of products) variants.push(...(await lemon(`/variants?filter[product_id]=${product.id}`)).data);
  const plans = classifyVariants(variants);
  for (const plan of ["monthly", "annual"]) if (!plans[plan]) throw new Error(`No ${plan} subscription variant on Novel Tracker Plus`);

  const url = `${api}/v1/billing/lemonsqueezy`;
  // Lemon Squeezy never returns a webhook's secret, so an existing hook is replaced.
  for (const hook of (await lemon(`/webhooks?filter[store_id]=${store.id}`)).data) {
    if (hook.attributes.url === url && hook.attributes.test_mode === testMode) await lemon(`/webhooks/${hook.id}`, { method: "DELETE" });
  }
  const secret = randomBytes(32).toString("hex");
  await lemon("/webhooks", { method: "POST", body: { data: {
    type: "webhooks",
    attributes: { url, events: EVENTS, secret, test_mode: testMode },
    relationships: { store: { data: { type: "stores", id: store.id } } }
  } } });

  console.log(`Webhook registered for ${url}${testMode ? " (test mode)" : ""}.`);
  console.log("Add these to the API's environment (/etc/novel-tracker/app.env on the VPS), then redeploy:\n");
  console.log([
    `LEMONSQUEEZY_API_KEY=${key}`,
    `LEMONSQUEEZY_STORE_ID=${store.id}`,
    `LEMONSQUEEZY_WEBHOOK_SECRET=${secret}`,
    `LEMONSQUEEZY_VARIANT_MONTHLY=${plans.monthly}`,
    `LEMONSQUEEZY_VARIANT_ANNUAL=${plans.annual}`,
    `LEMONSQUEEZY_VARIANT_LIFETIME=${plans.lifetime || ""}`,
    testMode ? "LEMONSQUEEZY_TEST_MODE=1" : ""
  ].filter(Boolean).join("\n"));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
