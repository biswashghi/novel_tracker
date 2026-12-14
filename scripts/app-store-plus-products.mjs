// Creates the Novel Tracker Plus products in App Store Connect, idempotently:
// the subscription group, the yearly and monthly subscriptions and the
// founding-supporter lifetime purchase, each with an en-US localization, a US
// base price (other storefronts follow Apple's equalization) and availability
// everywhere. It reads before it writes and skips anything already there.
//
//   APP_STORE_CONNECT_KEY_ID=… APP_STORE_CONNECT_ISSUER_ID=… APP_STORE_CONNECT_P8="$(cat key.p8)" \
//     node scripts/app-store-plus-products.mjs            # plan only
//     node scripts/app-store-plus-products.mjs --apply    # create
//
// Needs the Paid Applications agreement in place. Each product still needs a
// review screenshot and to be submitted with an app version (docs/plus.md).

import { importPKCS8, SignJWT } from "jose";
import { PLUS_PLANS } from "../src/lib/plus.js";

const API = "https://api.appstoreconnect.apple.com";
const BUNDLE_ID = process.env.NOVEL_TRACKER_APP_IDENTIFIER || "app.noveltracker.extension";
const GROUP_NAME = "Novel Tracker Plus";
const apply = process.argv.includes("--apply");

const CATALOG = {
  annual: { period: "ONE_YEAR", usd: ["14.99"], description: "Accent themes, your year in reading and every Plus feature, renewed yearly." },
  monthly: { period: "ONE_MONTH", usd: ["1.99"], description: "Accent themes, your year in reading and every Plus feature, renewed monthly." },
  lifetime: { usd: ["39.00", "39.99"], description: "Every Plus feature for good. Offered for the first 60 days only." }
};

let token = "";
async function request(path, { method = "GET", body } = {}) {
  token ||= await new SignJWT({ aud: "appstoreconnect-v1" })
    .setProtectedHeader({ alg: "ES256", kid: process.env.APP_STORE_CONNECT_KEY_ID, typ: "JWT" })
    .setIssuer(process.env.APP_STORE_CONNECT_ISSUER_ID)
    .setIssuedAt()
    .setExpirationTime("19m")
    .sign(await importPKCS8(process.env.APP_STORE_CONNECT_P8, "ES256"));
  if (method !== "GET" && !apply) {
    console.log(`would ${method} ${path}`);
    return { data: { id: `<new ${path.split("/").pop()}>` } };
  }
  const response = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function all(path) {
  const items = [];
  for (let next = path; next;) {
    const page = await request(next);
    items.push(...page.data);
    next = page.links?.next?.replace(API, "");
  }
  return items;
}

const rel = (type, id) => ({ data: { type, id } });

async function pricePoint(path, prices) {
  for (const price of prices) {
    const point = (await all(`${path}?filter[territory]=USA&limit=200`)).find((item) => item.attributes.customerPrice === price);
    if (point) return point;
  }
  throw new Error(`No US price point at ${prices.join(" or ")}`);
}

async function main() {
  for (const name of ["APP_STORE_CONNECT_KEY_ID", "APP_STORE_CONNECT_ISSUER_ID", "APP_STORE_CONNECT_P8"]) {
    if (!process.env[name]) throw new Error(`${name} is required`);
  }
  const [app] = (await request(`/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}`)).data;
  if (!app) throw new Error(`No app with bundle id ${BUNDLE_ID}`);
  const territories = (await all("/v1/territories?limit=200")).map((item) => ({ type: "territories", id: item.id }));

  let group = (await all(`/v1/apps/${app.id}/subscriptionGroups?limit=200`)).find((item) => item.attributes.referenceName === GROUP_NAME);
  if (!group) {
    group = (await request("/v1/subscriptionGroups", { method: "POST", body: { data: { type: "subscriptionGroups", attributes: { referenceName: GROUP_NAME }, relationships: { app: rel("apps", app.id) } } } })).data;
    await request("/v1/subscriptionGroupLocalizations", { method: "POST", body: { data: { type: "subscriptionGroupLocalizations", attributes: { name: GROUP_NAME, locale: "en-US" }, relationships: { subscriptionGroup: rel("subscriptionGroups", group.id) } } } });
  }

  for (const plan of PLUS_PLANS.filter((item) => item.id !== "lifetime")) {
    const spec = CATALOG[plan.id];
    const existing = apply || !group.id.startsWith("<")
      ? (await all(`/v1/subscriptionGroups/${group.id}/subscriptions?limit=200`)).find((item) => item.attributes.productId === plan.appleProductId)
      : null;
    if (existing) {
      console.log(`${plan.appleProductId} exists (${existing.attributes.state})`);
      continue;
    }
    const subscription = (await request("/v1/subscriptions", { method: "POST", body: { data: {
      type: "subscriptions",
      attributes: { name: `Plus ${plan.label}`, productId: plan.appleProductId, subscriptionPeriod: spec.period, familySharable: false, groupLevel: 1 },
      relationships: { group: rel("subscriptionGroups", group.id) }
    } } })).data;
    await request("/v1/subscriptionLocalizations", { method: "POST", body: { data: { type: "subscriptionLocalizations", attributes: { name: `Plus, ${plan.label.toLowerCase()}`, locale: "en-US", description: spec.description }, relationships: { subscription: rel("subscriptions", subscription.id) } } } });
    if (!apply) continue;
    const point = await pricePoint(`/v1/subscriptions/${subscription.id}/pricePoints`, spec.usd);
    const equalized = await all(`/v1/subscriptionPricePoints/${point.id}/equalizations?limit=200`);
    for (const each of [point, ...equalized]) {
      await request("/v1/subscriptionPrices", { method: "POST", body: { data: {
        type: "subscriptionPrices",
        attributes: { preserveCurrentPrice: false },
        relationships: { subscription: rel("subscriptions", subscription.id), subscriptionPricePoint: rel("subscriptionPricePoints", each.id) }
      } } });
    }
    await request("/v1/subscriptionAvailabilities", { method: "POST", body: { data: { type: "subscriptionAvailabilities", attributes: { availableInNewTerritories: true }, relationships: { subscription: rel("subscriptions", subscription.id), availableTerritories: { data: territories } } } } });
    console.log(`created ${plan.appleProductId}`);
  }

  const lifetime = PLUS_PLANS.find((item) => item.id === "lifetime");
  const existing = (await all(`/v1/apps/${app.id}/inAppPurchasesV2?limit=200`)).find((item) => item.attributes.productId === lifetime.appleProductId);
  if (existing) {
    console.log(`${lifetime.appleProductId} exists (${existing.attributes.state})`);
  } else {
    const purchase = (await request("/v2/inAppPurchases", { method: "POST", body: { data: {
      type: "inAppPurchases",
      attributes: { name: lifetime.label, productId: lifetime.appleProductId, inAppPurchaseType: "NON_CONSUMABLE", familySharable: false },
      relationships: { app: rel("apps", app.id) }
    } } })).data;
    await request("/v1/inAppPurchaseLocalizations", { method: "POST", body: { data: { type: "inAppPurchaseLocalizations", attributes: { name: "Founding supporter", locale: "en-US", description: CATALOG.lifetime.description }, relationships: { inAppPurchaseV2: rel("inAppPurchases", purchase.id) } } } });
    if (apply) {
      const point = await pricePoint(`/v2/inAppPurchases/${purchase.id}/pricePoints`, CATALOG.lifetime.usd);
      await request("/v1/inAppPurchasePriceSchedules", { method: "POST", body: {
        data: { type: "inAppPurchasePriceSchedules", relationships: { inAppPurchase: rel("inAppPurchases", purchase.id), baseTerritory: rel("territories", "USA"), manualPrices: { data: [{ type: "inAppPurchasePrices", id: "${base}" }] } } },
        included: [{ type: "inAppPurchasePrices", id: "${base}", attributes: { startDate: null }, relationships: { inAppPurchasePricePoint: rel("inAppPurchasePricePoints", point.id) } }]
      } });
      await request("/v1/inAppPurchaseAvailabilities", { method: "POST", body: { data: { type: "inAppPurchaseAvailabilities", attributes: { availableInNewTerritories: true }, relationships: { inAppPurchase: rel("inAppPurchases", purchase.id), availableTerritories: { data: territories } } } } });
    }
    console.log(`${apply ? "created" : "would create"} ${lifetime.appleProductId}`);
  }
  if (!apply) console.log("\nDry run: nothing was created. Re-run with --apply.");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
