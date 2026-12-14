import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { PLUS_PLANS } from "../src/lib/plus.js";
import { API_CONTRACTS } from "../src/lib/api-version.js";
import { verifyAppleJws } from "./apple-jws.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const ENTITLED = new Set(["active", "grace", "cancelled"]);
const LEMON_API = "https://api.lemonsqueezy.com/v1";
const APPLE_PRODUCTS = new Map(PLUS_PLANS.map((plan) => [plan.appleProductId, plan.product]));
const ROUTES = API_CONTRACTS.v1.endpoints;

export function readBillingConfig(env = process.env) {
  const launchAt = Date.parse(env.PLUS_LAUNCH_AT || "");
  const variants = {
    monthly: env.LEMONSQUEEZY_VARIANT_MONTHLY || "",
    annual: env.LEMONSQUEEZY_VARIANT_ANNUAL || "",
    lifetime: env.LEMONSQUEEZY_VARIANT_LIFETIME || ""
  };
  const web = {
    apiKey: env.LEMONSQUEEZY_API_KEY || "",
    storeId: env.LEMONSQUEEZY_STORE_ID || "",
    webhookSecret: env.LEMONSQUEEZY_WEBHOOK_SECRET || "",
    variants,
    testMode: env.LEMONSQUEEZY_TEST_MODE === "1",
    redirectUrl: env.PLUS_CHECKOUT_REDIRECT_URL || ""
  };
  web.configured = Boolean(web.apiKey && web.storeId && web.webhookSecret && variants.monthly && variants.annual);
  return {
    launchAt: Number.isFinite(launchAt) ? launchAt : null,
    foundingDays: Number(env.PLUS_FOUNDING_DAYS || 60),
    appleBundleIds: String(env.APPLE_APP_BUNDLE_IDS || "app.noveltracker.extension").split(",").map((id) => id.trim()).filter(Boolean),
    web
  };
}

export function launched(config, now = Date.now()) {
  return config.launchAt != null && now >= config.launchAt;
}

export function lifetimeOfferEnds(config, now = Date.now()) {
  if (!launched(config, now)) return null;
  const ends = config.launchAt + config.foundingDays * DAY_MS;
  return now < ends ? ends : null;
}

function rowActive(row, now, config) {
  if (!ENTITLED.has(row.status)) return false;
  if (row.source === "web" && row.environment !== "production" && !config.web.testMode) return false;
  return !row.expires_at || new Date(row.expires_at).getTime() > now;
}

/** The account's Plus status from its entitlement rows: a lifetime beats any expiry, then the latest. */
export function summarize(rows, config, now = Date.now()) {
  const active = rows.filter((row) => rowActive(row, now, config))
    .sort((left, right) => (right.expires_at ? new Date(right.expires_at).getTime() : Infinity) -
      (left.expires_at ? new Date(left.expires_at).getTime() : Infinity));
  const best = active.at(0);
  const lifetimeUntil = lifetimeOfferEnds(config, now);
  return {
    plus: best
      ? {
        active: true,
        product: best.product,
        source: best.source,
        expiresAt: best.expires_at ? new Date(best.expires_at).toISOString() : null,
        willRenew: Boolean(best.will_renew),
        manageable: best.source === "web" && Boolean(best.customer_id)
      }
      : { active: false, product: null, source: null, expiresAt: null, willRenew: false, manageable: false },
    offers: { lifetimeUntil: lifetimeUntil && new Date(lifetimeUntil).toISOString() },
    purchase: {
      web: launched(config, now) && config.web.configured,
      appStore: launched(config, now)
    }
  };
}

/* App Store */

/** The row an App Store transaction (and its renewal info) describes. */
export function appleRow(transaction, { renewal = null, notificationType = "", subtype = "" } = {}) {
  const product = APPLE_PRODUCTS.get(transaction.productId);
  if (!product || !transaction.originalTransactionId) return null;
  const expires = Number(transaction.expiresDate) || null;
  const grace = Number(renewal?.gracePeriodExpiresDate) || null;
  let status = "active";
  if (transaction.revocationDate) status = notificationType === "REFUND" ? "refunded" : "revoked";
  else if (notificationType === "EXPIRED" || notificationType === "GRACE_PERIOD_EXPIRED") status = "expired";
  else if (notificationType === "DID_FAIL_TO_RENEW" && subtype === "GRACE_PERIOD" && grace) status = "grace";
  return {
    source: "app_store",
    external_id: String(transaction.originalTransactionId),
    subject: String(transaction.appAccountToken || "").toLowerCase(),
    product,
    status,
    expires_at: status === "grace" ? new Date(grace) : expires ? new Date(expires) : null,
    will_renew: renewal ? renewal.autoRenewStatus === 1 : product !== "plus_lifetime" && status === "active",
    customer_id: null,
    environment: transaction.environment === "Sandbox" ? "sandbox" : "production",
    source_updated_at: new Date(Number(transaction.signedDate) || Date.now())
  };
}

/* Lemon Squeezy */

export function verifyLemonSignature(raw, signature, secret) {
  if (!secret || typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

function lemonProduct(variantId, config) {
  const entry = Object.entries(config.web.variants).find(([, id]) => id && String(id) === String(variantId));
  return entry ? PLUS_PLANS.find((plan) => plan.id === entry[0])?.product : null;
}

const LEMON_SUBSCRIPTION_STATUS = {
  on_trial: "active", active: "active", past_due: "grace", cancelled: "cancelled",
  paused: "paused", unpaid: "expired", expired: "expired"
};

/** The row a Lemon Squeezy webhook describes, or null for one about something else. */
export function lemonRow(event, config) {
  const name = event?.meta?.event_name || "";
  const data = event?.data;
  const attributes = data?.attributes || {};
  const subject = String(event?.meta?.custom_data?.subject || "");
  const environment = event?.meta?.test_mode ? "test" : "production";
  const updatedAt = new Date(attributes.updated_at || Date.now());
  if (data?.type === "subscriptions") {
    const product = lemonProduct(attributes.variant_id, config);
    if (!product) return null;
    const status = name === "subscription_payment_refunded" ? "refunded" : LEMON_SUBSCRIPTION_STATUS[attributes.status] || "expired";
    const ends = attributes.ends_at || attributes.renews_at;
    return {
      source: "web", external_id: `subscription:${data.id}`, subject, product, status,
      expires_at: ends ? new Date(ends) : null,
      will_renew: ["active", "grace"].includes(status) && !attributes.cancelled,
      customer_id: attributes.customer_id ? String(attributes.customer_id) : null,
      environment, source_updated_at: updatedAt
    };
  }
  if (data?.type === "subscription-invoices" && name === "subscription_payment_refunded") {
    return { refundSubscription: `subscription:${attributes.subscription_id}`, environment, source_updated_at: updatedAt };
  }
  if (data?.type === "orders") {
    const product = lemonProduct(attributes.first_order_item?.variant_id, config);
    if (product !== "plus_lifetime") return null;
    const status = attributes.status === "paid" ? "active" : attributes.refunded || attributes.status === "refunded" ? "refunded" : "pending";
    return {
      source: "web", external_id: `order:${data.id}`, subject, product, status, expires_at: null, will_renew: false,
      customer_id: attributes.customer_id ? String(attributes.customer_id) : null,
      environment, source_updated_at: updatedAt
    };
  }
  return null;
}

async function lemonRequest(config, path, { method = "GET", body, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(`${LEMON_API}${path}`, {
    method,
    headers: {
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
      authorization: `Bearer ${config.web.apiKey}`
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`Lemon Squeezy ${method} ${path} failed (${response.status})`);
  return response.status === 204 ? null : response.json();
}

/** A hosted checkout for the signed-in account; the URL carries no account data. */
export async function createCheckout(config, subject, plan, fetchImpl) {
  const body = {
    data: {
      type: "checkouts",
      attributes: {
        checkout_data: { custom: { subject } },
        product_options: config.web.redirectUrl ? { redirect_url: config.web.redirectUrl } : {},
        checkout_options: { embed: false },
        expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        test_mode: config.web.testMode
      },
      relationships: {
        store: { data: { type: "stores", id: String(config.web.storeId) } },
        variant: { data: { type: "variants", id: String(config.web.variants[plan]) } }
      }
    }
  };
  const result = await lemonRequest(config, "/checkouts", { method: "POST", body, fetchImpl });
  return result.data.attributes.url;
}

/* Storage */

export async function upsertEntitlement(db, row) {
  // An older notification arriving late never undoes a newer one, and a
  // purchase stays with the account it was first linked to (or moved to by
  // support), whatever account id later notifications carry.
  await db.query(
    `INSERT INTO entitlements (source, external_id, subject, product, status, expires_at, will_renew, customer_id, environment, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (source, external_id) DO UPDATE SET
       product = EXCLUDED.product, status = EXCLUDED.status, expires_at = EXCLUDED.expires_at,
       will_renew = EXCLUDED.will_renew, customer_id = COALESCE(EXCLUDED.customer_id, entitlements.customer_id),
       environment = EXCLUDED.environment, source_updated_at = EXCLUDED.source_updated_at, updated_at = now()
     WHERE entitlements.source_updated_at <= EXCLUDED.source_updated_at`,
    [row.source, row.external_id, row.subject, row.product, row.status, row.expires_at, row.will_renew, row.customer_id, row.environment, row.source_updated_at]
  );
}

/** True the first time an event is seen. */
export async function firstDelivery(db, source, eventId) {
  const result = await db.query(
    "INSERT INTO billing_events (source, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [source, eventId]
  );
  return result.rowCount === 1;
}

export async function entitlementsFor(db, subject, config, now = Date.now()) {
  const result = await db.query("SELECT * FROM entitlements WHERE subject = $1", [subject]);
  return summarize(result.rows, config, now);
}

/**
 * Every account that synced before launch gets a free year of Plus, once.
 * Runs at start-up and with the nightly cleanup; does nothing before launch.
 */
export async function grantFoundingYear(db, config, now = Date.now()) {
  if (!launched(config, now)) return 0;
  const result = await db.query(
    `INSERT INTO entitlements (source, external_id, subject, product, status, expires_at, source_updated_at)
     SELECT 'grant', 'founding-year:' || subject, subject, 'grant_year', 'active', $1, now()
     FROM sync_states WHERE created_at < $2
     ON CONFLICT DO NOTHING`,
    [new Date(config.launchAt + 365 * DAY_MS), new Date(config.launchAt)]
  );
  return result.rowCount;
}

/**
 * Before the account itself goes: cancel web subscriptions so they stop
 * billing, then drop the rows. App Store subscriptions can only be cancelled
 * by the reader in their Apple account settings.
 */
export async function deleteBillingData(db, subject, config, fetchImpl) {
  const rows = (await db.query("SELECT * FROM entitlements WHERE subject = $1", [subject])).rows;
  for (const row of rows) {
    if (row.source === "web" && row.external_id.startsWith("subscription:") && row.will_renew && config.web.apiKey) {
      await lemonRequest(config, `/subscriptions/${row.external_id.slice("subscription:".length)}`, { method: "DELETE", fetchImpl });
    }
  }
  await db.query("DELETE FROM entitlements WHERE subject = $1", [subject]);
  return { appStoreSubscription: rows.some((row) => row.source === "app_store" && row.will_renew) };
}

/* Routes */

const IN_APP_PLATFORMS = new Set(["safari", "safari-ios-app"]);

export function registerBilling(app, database, config, { fetchImpl = globalThis.fetch, verifyApple = verifyAppleJws } = {}) {
  app.get(ROUTES.entitlements.path, async (request) => entitlementsFor(database, request.userSubject, config));

  app.post(ROUTES.checkout.path, async (request, reply) => {
    const plan = String(request.body?.plan || "");
    // Apple requires in-app purchase for digital features sold in its apps.
    if (IN_APP_PLATFORMS.has(request.apiClientPlatform)) return reply.code(403).send({ error: "purchase in the app" });
    const summary = await entitlementsFor(database, request.userSubject, config);
    if (!summary.purchase.web) return reply.code(503).send({ error: "checkout is unavailable" });
    if (!["monthly", "annual", "lifetime"].includes(plan) || !config.web.variants[plan]) return reply.code(400).send({ error: "unknown plan" });
    if (plan === "lifetime" && !summary.offers.lifetimeUntil) return reply.code(410).send({ error: "the founding offer has ended" });
    if (summary.plus.product === "plus_lifetime") return reply.code(409).send({ error: "already a founding supporter" });
    return { url: await createCheckout(config, request.userSubject, plan, fetchImpl) };
  });

  app.post(ROUTES.billingPortal.path, async (request, reply) => {
    if (IN_APP_PLATFORMS.has(request.apiClientPlatform)) return reply.code(403).send({ error: "manage in the app" });
    const row = (await database.query(
      "SELECT customer_id FROM entitlements WHERE subject = $1 AND source = 'web' AND customer_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
      [request.userSubject]
    )).rows[0];
    if (!row || !config.web.apiKey) return reply.code(404).send({ error: "no web purchase" });
    const customer = await lemonRequest(config, `/customers/${row.customer_id}`, { fetchImpl });
    return { url: customer.data.attributes.urls.customer_portal };
  });

  app.post(ROUTES.appleTransaction.path, async (request, reply) => {
    let transaction;
    try {
      transaction = await verifyApple(request.body?.signedTransaction);
    } catch {
      return reply.code(400).send({ error: "invalid transaction" });
    }
    if (!config.appleBundleIds.includes(transaction.bundleId)) return reply.code(400).send({ error: "wrong app" });
    const row = appleRow(transaction);
    // The app sets appAccountToken to the account's id, so a purchase can't be claimed by another account.
    if (!row || row.subject !== String(request.userSubject).toLowerCase()) return reply.code(403).send({ error: "transaction belongs to another account" });
    await upsertEntitlement(database, row);
    return entitlementsFor(database, request.userSubject, config);
  });

  // Processor callbacks: no bearer token, authenticated by signature instead.
  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

    scope.post(ROUTES.lemonSqueezyWebhook.path, { config: { public: true } }, async (request, reply) => {
      const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.from("");
      if (!verifyLemonSignature(raw, request.headers["x-signature"], config.web.webhookSecret)) return reply.code(401).send({ error: "bad signature" });
      const event = JSON.parse(raw.toString("utf8"));
      if (!(await firstDelivery(database, "web", createHash("sha256").update(raw).digest("hex")))) return { ok: true, duplicate: true };
      const row = lemonRow(event, config);
      if (row?.refundSubscription) {
        await database.query(
          "UPDATE entitlements SET status = 'refunded', will_renew = false, updated_at = now() WHERE source = 'web' AND external_id = $1",
          [row.refundSubscription]
        );
      } else if (row?.subject) {
        await upsertEntitlement(database, row);
      } else if (row) {
        request.log.warn({ event: "billing-webhook-without-account" }, "Lemon Squeezy event has no account");
      }
      return { ok: true };
    });

    scope.post(ROUTES.appStoreWebhook.path, { config: { public: true } }, async (request, reply) => {
      let notification;
      try {
        const body = JSON.parse(Buffer.isBuffer(request.body) ? request.body.toString("utf8") : "{}");
        notification = await verifyApple(body.signedPayload);
      } catch {
        return reply.code(400).send({ error: "invalid notification" });
      }
      if (!(await firstDelivery(database, "app_store", String(notification.notificationUUID)))) return { ok: true, duplicate: true };
      const data = notification.data || {};
      if (data.bundleId && !config.appleBundleIds.includes(data.bundleId)) return { ok: true, ignored: true };
      if (!data.signedTransactionInfo) return { ok: true };
      const transaction = await verifyApple(data.signedTransactionInfo);
      const renewal = data.signedRenewalInfo ? await verifyApple(data.signedRenewalInfo) : null;
      const row = appleRow(transaction, { renewal, notificationType: notification.notificationType, subtype: notification.subtype });
      if (!row) return { ok: true, ignored: true };
      if (!row.subject) {
        // Bought without an account token: only update a purchase already linked to one.
        const existing = await database.query("SELECT subject FROM entitlements WHERE source = 'app_store' AND external_id = $1", [row.external_id]);
        if (!existing.rowCount) return { ok: true, ignored: true };
        row.subject = existing.rows[0].subject;
      }
      await upsertEntitlement(database, row);
      return { ok: true };
    });
  });
}
