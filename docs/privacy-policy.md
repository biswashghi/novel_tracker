# Novel Tracker privacy policy

Novel Tracker works without an account. When used locally, reading data remains
in the browser's extension storage and is not sent to Novel Tracker servers.

New chapter checks use public lists on Royal Road, Archive of Our Own, Wattpad,
Wuxiaworld, Light Novels Translations, ReadNovelFull, Re:Library, Konkon, Tapas,
SpaceBattles, Sufficient Velocity, The Wandering Inn, Syosetu and Kakuyomu.
Syosetu checks use its public metadata API. By default the extension
contacts these sites directly without cookies. Successful checks are normally
six hours apart. Turning off **Check for new chapters** stops future checks
and deletes the local results.

**Use shared chapter checks** is optional and off by default on each device.
When signed in, the extension sends the site and public book identifier to
Novel Tracker with the authenticated request. This can reveal reading interests.
The request omits bookmarks and reading history. The shared catalog keeps
public chapter metadata without a subscriber list. Checks stop after eight
days without demand for that book from any reader. Expired entries are
removed hourly. If a result is unavailable, the extension checks the site
directly. Signing out or turning off shared checks stops new catalog requests.

Novel Tracker also counts how long a tracked chapter is open and in use (in
view, with scrolling, typing or pointer movement in the last minute), to show
reading time this week and how long new chapters might take. Those totals stay
in that browser's extension storage; they are not sent to Novel Tracker
servers or synchronized.

On iPhone and iPad, the Safari extension also shares the most recently tracked
chapter (novel title, chapter label, chapter URL and when it was read) with the
Novel Tracker app on the same device, through that device's keychain, so the app
can show it. It is replaced on each save, never leaves the device, and is not
sent to Novel Tracker servers.

If a reader chooses **Sign in with Google** or **Sign in with Apple**, Novel
Tracker receives the account identifier, name, and email supplied through
Keycloak. Readers who use Sign in with Apple may choose Apple's private email
relay, in which case Novel Tracker only ever sees the relay address. Novel
Tracker also stores the reader's saved novel titles, source sites, chapter URLs,
chapter labels, cover URLs, reading status, chapter history, where in the
current chapter the reader stopped (a paragraph number, a short fingerprint of
that paragraph's opening words, and how far down the page), and
synchronization timestamps. This information is used only to synchronize the reader's library
across their devices. Novel Tracker does not sell the information, use it for
advertising, or run behavioral analytics.

Signing in with Google and signing in with Apple create two separate Novel
Tracker accounts, even when both use the same email address, and each keeps its
own synced library.

Readers may sign out at any time without deleting the library stored on that
device. **Delete Account** — available in the Novel Tracker app on iPhone and
iPad, and on the library page in any browser — permanently deletes the Novel
Tracker account together with everything synchronized to it, and removes the
account from the identity provider. For accounts created with Sign in with
Apple, Novel Tracker also revokes its Apple token, so the app stops appearing
under Sign in with Apple in iOS Settings. The library stored on the device is
retained and can be exported beforehand. Deleted-novel tombstones are retained
for up to 30 days to prevent offline devices from restoring stale records.

## Novel Tracker Plus and tips

Plus is optional. It is sold on the web by Lemon Squeezy, which acts as the
merchant of record, and in the Novel Tracker app on iPhone and iPad by Apple.
Card numbers, billing addresses and payment details go to them and are never
seen or stored by Novel Tracker. For each purchase, Novel Tracker stores only
the account it belongs to, the plan, its status and renewal or end date, the
processor's identifier for the purchase (and, for web purchases, the
processor's customer number, to open its billing page), and when it last
changed. Apple and Lemon Squeezy tell the Novel Tracker server when a purchase
renews, lapses or is refunded. Web checkout opens Lemon Squeezy's own page; the
checkout link carries no account information. **Delete Account** also deletes
these records and cancels a web subscription; an App Store subscription can
only be cancelled in the reader's Apple account settings.

A **Support Novel Tracker** link in Chrome and Firefox opens a separate tip
page. Tips are handled entirely by that page's provider and unlock nothing.

The accent theme and the year-in-reading recap that Plus unlocks are computed
on the device from the library already stored there.

JSON export and import occur only when explicitly initiated by the reader.

On Firefox, local-only use declares no required off-device data collection. If
a reader chooses sign-in, Firefox requests its built-in optional permissions for
authentication information, identifying information, browsing activity,
website activity, and website content before Novel Tracker starts the OAuth and
synchronization flow. Denying that request leaves the reader signed out and the
library local.
