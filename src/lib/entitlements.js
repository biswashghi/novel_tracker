import { API_ROUTES } from "./api-version.js";
import { getAccountStatus } from "./auth.js";
import { ENTITLEMENTS_KEY } from "./plus.js";

const REFRESH_MS = 6 * 60 * 60 * 1000;

/**
 * The signed-in account's Plus status, refreshed from the API at most every
 * six hours unless forced. Offline, the last answer for the same account
 * stands (plusActive allows for its expiry). Signed out, there is none.
 */
export async function refreshEntitlements({ client, storage, force = false }) {
  const account = await getAccountStatus();
  const cached = (await storage.get(ENTITLEMENTS_KEY))[ENTITLEMENTS_KEY];
  if (!account.signedIn) {
    if (cached) await storage.remove(ENTITLEMENTS_KEY);
    return null;
  }
  const own = cached?.subject === account.subject ? cached : null;
  if (!force && own && Date.now() - own.fetchedAt < REFRESH_MS) return own;
  try {
    const body = await client.request(API_ROUTES.entitlements);
    const next = { plus: body.plus, offers: body.offers, purchase: body.purchase, subject: account.subject, email: account.email, fetchedAt: Date.now() };
    await storage.set({ [ENTITLEMENTS_KEY]: next });
    return next;
  } catch {
    return own;
  }
}
