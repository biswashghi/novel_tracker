# Novel Tracker Plus: how it works and how to launch it

This implements M0, M2 and M3 of the [monetization plan](monetization-plan.md):
tips, account entitlements, web checkout, App Store purchases, the free year
for existing accounts, the founding offer, and the first two Plus features.
Everything is built, tested and dormant until `PLUS_LAUNCH_AT` is set.

## What is automatic

| Piece | Where |
|---|---|
| Entitlements per account, from any purchase route | `server/billing.js`, `entitlements` table |
| Web checkout for the signed-in account (no email or token in the URL) | `POST /v1/account/checkout` → Lemon Squeezy hosted checkout |
| Web renewals, cancellations, refunds, lifetime orders | `POST /v1/billing/lemonsqueezy`, HMAC-verified, idempotent |
| App Store purchases, renewals, grace periods, refunds and revocations | StoreKit 2 in the iOS app → `POST /v1/account/entitlements/apple`, plus App Store Server Notifications V2 at `POST /v1/billing/app-store`; both verify Apple's certificate chain to Apple Root CA - G3 |
| Billing page for web subscribers | `POST /v1/account/billing-portal` → Lemon Squeezy customer portal |
| Free year for every account that synced before launch | Granted at start-up and nightly once `PLUS_LAUNCH_AT` has passed |
| Founding-supporter lifetime only for 60 days | Server refuses it after `PLUS_FOUNDING_DAYS`; the app and pages hide it |
| No outside payment links in Safari | `scripts/build.mjs` rewrites `lib/payments-config.js` for Safari; `tests/plus-client.test.mjs` checks the build |
| Account deletion | Cancels renewing web subscriptions, deletes entitlement rows, and tells the reader to cancel an App Store subscription themselves |
| Offline readers keep Plus | The extension caches the entitlement and allows 7 days past expiry |
| App Store products | `scripts/app-store-plus-products.mjs` creates the group, both subscriptions and the lifetime purchase with prices and availability |
| Lemon Squeezy wiring | `scripts/billing-setup.mjs` finds the store and variants, registers the webhook and prints the server configuration |
| Plus features | Accent themes (Jade, Indigo, Plum) and the year-in-reading recap on the library page |

## Steps only the owner can do

These need the owner's identity, money, legal judgment or store accounts.
Do them in order; each says what to run or paste afterwards.

1. **Decide the open questions in the plan**: seller identity and tax
   registration, prices, and whether to offer the founding lifetime. Prices in
   `src/lib/plus.js` and the scripts are $14.99 a year, $1.99 a month and $39
   lifetime; change them there if needed.
2. **Tips:** create the tip page (Ko-fi or GitHub Sponsors), put its URL in
   `SUPPORT_URL` in `src/lib/payments-config.js`, and set it as the AMO
   listing's contributions URL.
3. **Lemon Squeezy:** create the account and store and finish identity and
   payout verification. Create one product named **Novel Tracker Plus** with
   three variants: a monthly subscription ($1.99), a yearly subscription
   ($14.99), and a one-time **Founding supporter** ($39). Create an API key,
   then run:

   ```bash
   LEMONSQUEEZY_API_KEY=… node scripts/billing-setup.mjs
   ```

   Add the lines it prints to `/etc/novel-tracker/app.env` on the VPS. For a
   staging run against test mode, add `--test-mode`.
4. **App Store Connect:** accept the Paid Applications agreement and add
   banking and tax details. Then create the products:

   ```bash
   APP_STORE_CONNECT_KEY_ID=… APP_STORE_CONNECT_ISSUER_ID=… APP_STORE_CONNECT_P8="$(cat AuthKey.p8)" node scripts/app-store-plus-products.mjs --apply
   ```

   Without `--apply` it only lists what it would create. Then, in App Store
   Connect: upload a review screenshot for each product (the Plus card in the
   iPhone app), and under App Information set **App Store Server Notifications**
   (Version 2) for both Production and Sandbox to
   `https://api.novel.bghimire.com/v1/billing/app-store`. Submit the products
   with the next app version.
5. **Legal review:** read `docs/terms-of-sale.md` and the Plus section of
   `docs/privacy-policy.md`, and add the seller's legal name where your
   jurisdiction requires it. Update each store's data disclosure: purchase
   history is linked to the account, it is not used for tracking, and it is
   handled by Apple or Lemon Squeezy.
6. **Launch:** pick the date and set `PLUS_LAUNCH_AT=2027-…T…Z` in
   `/etc/novel-tracker/app.env`, then deploy. At that moment checkout opens,
   the founding offer starts its 60 days, and every existing account gets its
   free year. Ship the client release (version bump PR) before or with it, and
   add release notes from the listing copy below.

## Support tasks

**Move a purchase between accounts** (bought while signed in with Google, now
using Apple). On the VPS:

```bash
sudo docker compose -p novel-tracker exec postgres psql -U novel_tracker -d novel_tracker \
  -c "UPDATE entitlements SET subject = '<new subject>' WHERE subject = '<old subject>' AND source <> 'grant';"
```

Later notifications keep the purchase on the new account.

**Grant Plus by hand** (press, a refund dispute you resolve in the reader's
favour):

```sql
INSERT INTO entitlements (source, external_id, subject, product, status, expires_at, source_updated_at)
VALUES ('grant', 'manual:<reason>:<subject>', '<subject>', 'grant_year', 'active', now() + interval '1 year', now());
```

**Refunds** issued in the Lemon Squeezy dashboard or by Apple end Plus
automatically through the webhooks.

## Testing before launch

- `make staging-test` runs the billing integration suite against the stack with
  test-only values (`compose.staging.yml`): signed and forged webhooks,
  duplicate delivery, refund relocking, the Safari checkout refusal and the
  ended founding offer.
- **Apple sandbox:** in Xcode, choose `safari-app/NovelTrackerPlus.storekit` as
  the scheme's StoreKit configuration to buy without App Store Connect. With
  real products, TestFlight purchases use the sandbox, and the server accepts
  sandbox transactions so that App Review can test them.
- **Web test mode:** run `billing-setup.mjs --test-mode`, set
  `LEMONSQUEEZY_TEST_MODE=1` on a staging API, and buy with Lemon Squeezy's
  test card.

## Listing copy

For the Chrome, Firefox and App Store descriptions when Plus launches:

> Novel Tracker is free: tracking on every supported site, sync, export,
> history, stats and new-chapter checks, with no limit on novels or devices.
> **Novel Tracker Plus** is an optional upgrade that adds accent themes and your
> year in reading, and pays for the servers and new features. If Plus ends,
> nothing is lost.

## Configuration reference

| Variable | Meaning |
|---|---|
| `PLUS_LAUNCH_AT` | ISO time sales open and the free year is granted. Unset: nothing is sold |
| `PLUS_FOUNDING_DAYS` | Days the founding lifetime is offered after launch (60) |
| `PLUS_CHECKOUT_REDIRECT_URL` | Optional page Lemon Squeezy returns to after paying |
| `APPLE_APP_BUNDLE_IDS` | Bundle ids whose App Store transactions are accepted |
| `LEMONSQUEEZY_API_KEY`, `LEMONSQUEEZY_STORE_ID`, `LEMONSQUEEZY_WEBHOOK_SECRET` | From `billing-setup.mjs` |
| `LEMONSQUEEZY_VARIANT_MONTHLY`, `_ANNUAL`, `_LIFETIME` | From `billing-setup.mjs` |
| `LEMONSQUEEZY_TEST_MODE` | `1` on staging only: test-mode checkouts and purchases count |
