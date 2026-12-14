// Novel Tracker Plus: the plans, shared by the extension pages, the server and
// (by product id) the Apple app. Prices here are the web checkout's; the App
// Store shows its own localized ones.

export const PLUS_PLANS = Object.freeze([
  Object.freeze({ id: "annual", product: "plus_annual", label: "Yearly", price: "$14.99", period: "a year", appleProductId: "app.noveltracker.plus.annual" }),
  Object.freeze({ id: "monthly", product: "plus_monthly", label: "Monthly", price: "$1.99", period: "a month", appleProductId: "app.noveltracker.plus.monthly" }),
  Object.freeze({ id: "lifetime", product: "plus_lifetime", label: "Founding supporter", price: "$39", period: "once", appleProductId: "app.noveltracker.plus.lifetime" })
]);

export const PLUS_PRODUCT_LABELS = Object.freeze({
  plus_annual: "Plus, yearly",
  plus_monthly: "Plus, monthly",
  plus_lifetime: "Founding supporter",
  grant_year: "A free year of Plus"
});

/** A cached entitlement keeps working offline this long past its expiry. */
export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export const ENTITLEMENTS_KEY = "novel-tracker:entitlements";

/** Whether a cached `{ plus, fetchedAt }` grants Plus now, allowing for being offline. */
export function plusActive(cache, now = Date.now()) {
  const plus = cache?.plus;
  if (!plus?.active) return false;
  if (!plus.expiresAt) return true;
  const expires = Date.parse(plus.expiresAt);
  return Number.isFinite(expires) && now < expires + OFFLINE_GRACE_MS;
}
