# Monetization plan

Written 2026-12-13 against `main` at `a413444` (1.3.0). Complements the
[technical roadmap](technical-roadmap.md) and the
[site reliability and VPS plan](site-reliability-and-vps-plan.md), whose
features and measurements this plan builds on.

**Status (2026-12-14):** the code for M0, M2 and M3 is built and dormant
until launch; [plus.md](plus.md) lists what is automatic and the steps that
need the owner. Plus launches with accent themes and the year-in-reading recap
(both from [What to charge for](#what-to-charge-for)); the native library and
server-checked new chapters follow as their own projects.

## Recommendation

**Keep everything that ships today free. Take tips now. Sell an optional
cross-platform subscription, Novel Tracker Plus, once there is a feature worth
paying for and enough readers for it to pay off.** Charge for things that cost
money to run or that are new native depth. Don't use ads, sell data, inject
affiliate links or limit the library.

The main constraint is scale, not price. The 2026-12-12 production baseline
showed 11 synced accounts and 60 sync requests a day. At that size, any model
earns tens of dollars a month at most. The plan therefore stays cheap and
reversible until the numbers in [M1](#m1--measure-and-grow) justify more.

| Stage | What ships | Gate to move on |
|---|---|---|
| M0 · Supporters | Tip links on Chrome and Firefox, an optional tip jar on Apple | None, start now |
| M1 · Measure and grow | Install and retention numbers, listing and reliability work | About 1,000 weekly active users, or tips showing clear demand |
| M2 · Entitlements | Paid status on the account, web checkout, StoreKit, privacy updates | Plumbing tested end to end in staging |
| M3 · Plus launch | First paid feature, founding offer, free year for existing accounts | Feature passes the usual four-store release |
| M4 · Review | Monthly revenue and cost check, keep or simplify | Ongoing |

## Starting point

**Free today, and staying free.** Taking something away that readers already
use breaks trust out of proportion to the revenue it would bring in.

- Local library, automatic tracking on all 14 sites, manual saves elsewhere
- Chapter history, trash and undo, linking a novel across sites
- JSON and CSV export and import, plus account and data deletion
- Sign-in and sync on all four platforms, on the 15-minute poll
- In-browser new-chapter checks for Royal Road, AO3, Wattpad and Wuxiaworld
- Reading stats, heatmap, reading time, resume position, dark mode

**Running costs.** The Apple Developer Program costs $99 a year. The API,
Keycloak and PostgreSQL share a 2 vCPU, 2 GiB VPS with other services.
Keycloak uses the most memory, 506 MiB working and an 842 MiB peak. The
per-account cost is negligible: 29 MB of database for 11 accounts, mostly the
mutation log, which A3 compacts. Fill in the VPS share and domain in the
break-even line under [Pricing](#pricing).

## Constraints that shape the model

| Channel | Rule | Consequence |
|---|---|---|
| Chrome Web Store | No built-in payments. Affiliate links need disclosure on the listing and in the UI, plus a user action and a direct benefit each time ([policy](https://developer.chrome.com/docs/webstore/program-policies/affiliate-ads)) | Sell through our own checkout. Background affiliate injection is out |
| Firefox AMO | No built-in payments. Monetization must be disclosed, with opt-in for any personal data it uses ([policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)) | Same checkout as Chrome. Use the listing's contributions link for tips |
| Apple, iOS and macOS | In-app purchase is required to unlock digital features (3.1.1). A purchase made elsewhere can unlock the app if it is also sold as an in-app purchase (3.1.3(b)). The US storefront has allowed external links since May 2025, but the commission on them is unclear | Plus must be an in-app purchase on Apple. The bundled Safari extension pages count as part of the app, so external purchase or tip links must not appear in Safari builds |
| Our privacy policy | "Does not sell the information, use it for advertising, or run behavioral analytics" | No ads, no analytics SDKs. Payment data stays with the processor |
| AGENTS.md API rules | New routes are registered and versioned. The usage ledger never holds account data | Entitlements get their own registered route. Revenue metrics come from the processors, not the ledger |

**Content risk.** NovelBin, NovelFire and ReadNovelFull are aggregators, and
the rights to what they host are unclear. Charging money raises the stakes with
the stores and payment processors. Keep paid features independent of any one
site, and don't name aggregator sites in paid marketing copy.

## What to charge for

| Candidate | Roadmap | Why it fits Plus | Cost to us |
|---|---|---|---|
| Native library on iPhone, iPad and Mac, plus a Continue reading widget and Shortcuts | [C1](technical-roadmap.md#c1-native-library-on-ios-and-macos-plus-widgets) | The most visible new value. Apple is the platform that requires in-app purchase anyway, and Safari's background limits make a native app a real fix | Development only, no new server load |
| Server-checked new chapters with phone notifications | Extends [B1](technical-roadmap.md#b1-new-chapter-detection-backlog-item-1-needs-a2) | Works with the browser closed and on iOS, where background polling is unreliable. This is the feature readers ask for most | Server fetches and push delivery. Fetch each source once for all subscribers and limit it to sites with feeds or APIs whose terms allow it |
| Instant sync by push | [C2](technical-roadmap.md#c2-faster-sync-propagation-fixes-c7) real step | Ongoing server and push cost per device | Push subscriptions table and fan-out. The cheap step, a 30-second poll while open, stays free |
| Year in reading recap and long-range stats | New | Uses data already on the device, so it is cheap and easy to share | Development only |
| App icons and themes | New | Common way to support an app, especially on Apple | Small |

**Never paid:** existing features, the number of novels or devices, export,
deletion, parser fixes for any site, and end-to-end encryption
([C3](technical-roadmap.md#c3-end-to-end-encrypted-sync-needs-a1-and-a3-fixes-c6)).
Privacy shouldn't be a paid feature.

**When a subscription lapses, nothing is lost.** Plus features stop and the
library, history and sync keep working.

## Pricing

- **Plus:** $1.99 a month or $14.99 a year, with the annual plan shown first.
  Use the same prices on every platform through Apple's price tiers and the
  merchant of record's regional pricing.
- **Founding supporter lifetime:** $39, for 60 days after launch only.
  Lifetime is affordable because each account costs cents a year to serve. The
  time limit keeps a recurring cost from becoming permanently unpaid.
- **Existing accounts:** every account that exists before launch gets a free
  year of Plus as thanks.

Net revenue from a $14.99 annual plan:

| Route | Fee | Net |
|---|---|---|
| App Store, Small Business Program | 15% | about $12.74, before VAT that Apple deducts in some regions |
| Merchant of record (Paddle or Lemon Squeezy) | about 5% + $0.50 | about $13.74, with sales tax and VAT handled by the processor |

**Break-even:** annual subscribers needed ≈ fixed yearly cost ÷ $13. At $300 a
year in fixed costs (Apple plus a VPS share), that is about 23 subscribers.
Freemium products commonly convert 1–5% of active users, which puts break-even
at roughly 500–2,000 weekly active users. That is the reason M1 comes first.

## M0 · Supporters

- [ ] Choose one tip platform, such as GitHub Sponsors or Ko-fi, and set it as
  the AMO listing's contributions link.
- [x] Add a quiet "Support Novel Tracker" link to the library page's Settings
  menu and to `docs/support.md`. Show it in Chrome and Firefox builds only:
  gate it on the build target in `scripts/build.mjs` so Safari builds never
  include it.
- [ ] Optional: on Apple, add a tip jar of consumable in-app purchases in the
  containing app. Tips unlock nothing.
- [ ] Mention tips in the next release notes and in the Chrome and AMO listing
  descriptions.

Done when a tip can be made from both browser stores and the Safari bundle
contains no external payment link.

## M1 · Measure and grow

- [ ] Record weekly active users and installs every month from the Chrome
  developer dashboard, AMO statistics and App Store Connect, alongside the
  synced-account count. Keep these figures in this document, not in code.
- [ ] Add only anonymous, bucketed counts to the API usage ledger, under its
  existing rules. No per-account values and no client-side analytics.
- [ ] Finish S1–S4 in the [reliability plan](site-reliability-and-vps-plan.md).
  A broken parser loses a reader faster than any price would.
- [ ] Work on discovery: store listing keywords, screenshots, and posts in
  reader communities (Royal Road and AO3 forums, web novel subreddits) for
  each release.

Move on at about 1,000 weekly active users across stores, or earlier if tips
show clear demand. If growth stalls well below that, stay in M0. Tips alone
will cover costs at this scale.

## M2 · Entitlements

Plus belongs to the Novel Tracker account, so a purchase on any platform
unlocks every platform where the reader signs in. Google and Apple sign-ins
are separate accounts, so the purchase UI must name the account it applies to,
and support needs a way to move a purchase between them.

**Server**

- [x] Add an `entitlements` table keyed by subject, with source (App Store or
  web), product, status, expiry, the processor's transaction or customer id,
  and timestamps. Never store card data.
- [x] Add webhook handlers for App Store Server Notifications V2 (JWS, which
  `jose` already verifies) and for the merchant of record. Verify signatures,
  make handlers idempotent per notification id, and handle renewal, refund,
  revocation and billing retry.
- [x] Add `GET /v1/account/entitlements` as an additive v1 route, register it
  in `docs/api-versions.json`, and pass `npm run api:compatibility`. It
  requires the existing version and platform headers.
- [x] Delete entitlement rows together with the account in
  `DELETE /v1/account`.

**Clients**

- [x] Cache the entitlement with its expiry plus a 7-day offline grace
  period, so a reader on a plane keeps Plus.
- [x] Chrome and Firefox: the upgrade button opens the hosted checkout in a
  new tab, with the account identified by a short-lived signed token rather
  than an email address.
- [x] Apple: use StoreKit 2 in the containing app, set `appAccountToken` to
  the account's UUID, and add Restore Purchases. Only the app sells Plus. The
  extension pages show status and point to the app.

**Policy and release**

- [x] Update the [privacy policy](privacy-policy.md): name the payment
  processors and list exactly what is stored. Update each store's data
  disclosure.
- [x] Add terms of sale and a refund policy, and link them from checkout and
  the App Store listing.
- [x] Tests, covering only the branches that matter: expiry and grace,
  rejected signatures, duplicate notifications, refund revocation, and
  account deletion.

Done when a sandbox purchase on each route unlocks a test flag on all four
platforms in staging, and a refund locks it again.

## M3 · Plus launch

Launch Plus with its first headline feature rather than as an empty tier.
**Start with the C1 native library and widget.** Apple's platforms already
require in-app purchase, the feature adds no server load or privacy change,
and it fixes a pain readers feel. Server-checked new chapters should follow
as the second feature. It needs its own privacy review and an opt-in, because
the server would fetch public chapter lists for subscribers' novels.

- [ ] Ship the feature behind the entitlement with one version bump and
  release notes, following [docs/release.md](release.md).
- [x] Grant existing accounts their free year and announce the founding offer.
- [ ] Update the store listings to say what is free, what Plus adds and how
  lapsing works.

## M4 · Review

Check monthly: paying subscribers, conversion from weekly active users,
churn, refunds, Plus-related support requests, and server cost per account.

After six months, if subscriptions are still below break-even and tips cover
costs, end new Plus sales, honor the existing subscriptions, and make the
Plus features free. Keeping a payment system running costs more than it
brings in at that size.

## What not to do

- **Ads**, in extension pages or on reading sites. They break the privacy
  policy and Mozilla's rules, and readers dislike them.
- **Affiliate links added to chapter pages or carts.** A disclosed "Buy on
  Kindle" or "Read on Webnovel" button that the reader clicks is allowed in
  principle, but it earns little and needs disclosure everywhere. Defer it.
- **Selling or sharing reading data**, or adding analytics SDKs.
- **Paywalling** anything listed under [Starting point](#starting-point), or
  limiting the number of novels or devices.
- **Revenue analytics in the API usage ledger.**

## Decisions for the owner

1. Seller identity: sole proprietor or a company, and the tax registration
   behind the merchant of record and App Store Connect agreements.
2. Tip platform for M0.
3. Price points and whether to offer the founding lifetime.
4. Whether aggregator sites stay named in store listing copy once Plus exists.

## Sources

- [Chrome Web Store affiliate ads policy](https://developer.chrome.com/docs/webstore/program-policies/affiliate-ads)
  and [2025 update](https://developer.chrome.com/blog/cws-policy-update-affiliate-ads-2025)
- [Firefox add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)
  and [making money from extensions](https://extensionworkshop.com/documentation/publish/make-money-from-browser-extensions)
- [Apple's May 2025 US guideline change](https://techcrunch.com/2025/05/02/apple-changes-us-app-store-rules-to-let-apps-redirect-users-to-their-own-websites-for-payments)
  and [2024 link-out commission](https://www.macrumors.com/2024/01/16/us-app-store-alternative-purchase-option)
