# Novel Tracker privacy policy

> **Looking for app support?** [Visit Novel Tracker Support](https://novel.bghimire.com/support/)
> or [email bghimire.studio+noveltracker@gmail.com](mailto:bghimire.studio+noveltracker@gmail.com).

Novel Tracker works without an account. When used locally, reading data remains
in the browser's extension storage and is not sent to Novel Tracker servers.

New chapter checks use public lists on Royal Road, Archive of Our Own, Wattpad,
Wuxiaworld, Light Novels Translations, NovelFull, ReadNovelFull, Re:Library, Konkon, Tapas,
SpaceBattles, Sufficient Velocity, The Wandering Inn, Syosetu, Kakuyomu, WEBTOON,
FreeWebNovel.net, Peaches at Dusk, Jadefish Translation and Chrysanthemum Garden. Syosetu checks use its public metadata API, and WEBTOON checks use the
public episode list of its mobile site. By default the extension
contacts these sites directly without cookies. Successful checks are normally
six hours apart. Turning off **Check for new chapters** stops future checks
and deletes the local results.

When artwork is missing, the library can request the visible book’s public
novel page directly from its supported site without cookies. It uses the
image URL to display the cover and remembers the lookup only while the
library is open. Turn off **Find missing covers** in Settings to stop these
page requests.

**Shared chapter checks** is optional and off by default on each device.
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

On iPhone, iPad and Mac, the Safari extension also shares the most recently
tracked chapter (novel title, chapter label, chapter URL and when it was read)
with the Novel Tracker app and its widget on the same device, through that
device's keychain, so they can show it. It is replaced on each save, never leaves
the device, and is not sent to Novel Tracker servers. The same keychain records
whether the extension is on, so the share menu can say if a novel is tracked
automatically.

After signing in, the Novel Tracker app for iPhone, iPad and Mac also shows the
reader's synced library. It keeps a copy for each account in the app's own
storage on that device, which is not included in device backups. The titles,
chapters and links of the novels being read are also kept in the device's
keychain for the app's Home Screen, Lock Screen and desktop widgets. Signing out
removes the widget's copy and keeps the library copy for the next sign-in;
deleting the account from the app removes both. Removing the app from an iPhone
or iPad also removes the library copy. As the extension does in a browser, the app contacts supported
reading sites directly for covers and new chapters, without cookies.

The optional Kindle web library uses a browser cookie to keep you signed in.
By default, the server keeps the session in memory for up to eight hours.
If you choose **Remember this Kindle**, the server stores a hash of the
cookie, your account identifier and the session's creation and expiry times
in its database. This sign-in expires after 30 days of inactivity or 90 days
from sign-in, whichever comes first. You can sign out on this device or
revoke all remembered Kindle sessions from the library.

Searches and book selections go to the server and may appear in the Kindle
browser's history. The shelf uses cached public chapter counts. **Open**
takes you directly to the original site. **Read** asks Novel Tracker's
server to load the public chapter from the reading site without sending
your account details or browser cookies. The server sends the chapter to
your Kindle without saving its text in the database. Page turns within
that chapter stay on the device. The server temporarily keeps the next
chapter link and bookmark details in memory. **Next chapter & save**
loads the next chapter and syncs the new bookmark if successful.
Bookmark and status edits also sync to your account.

On iPhone and iPad, choosing **Novel Tracker** in the share menu reads the
page's address and, in Safari, its title, chapter and cover link, only when the
reader chooses it. When only a link to a supported site is shared, it opens that
page out of sight, without cookies, to read the same details. What the reader
saves waits in the device's keychain until the app adds it to their library, and
then syncs like any other chapter.

If a reader chooses **Sign in with Google** or **Sign in with Apple**, Novel
Tracker receives the account identifier, name, and email supplied through
Keycloak. Readers who use Sign in with Apple may choose Apple's private email
relay, in which case Novel Tracker only ever sees the relay address. Novel
Tracker also stores the reader's saved novel titles, source sites, chapter URLs,
chapter labels, cover URLs, reading status, chapter history, notes, tags, ratings, links between editions, and
synchronization timestamps. Older versions may also sync a paragraph number,
a short fingerprint of its opening words and a scroll percentage. Current
versions preserve this data for compatibility but no longer record it or use
it to scroll the page. This information is used only to synchronize the
reader's library across their devices. Novel Tracker does not sell the information, use it for
advertising, or run behavioral analytics.

Signing in with Google and signing in with Apple create two separate Novel
Tracker accounts, even when both use the same email address, and each keeps its
own synced library. The Safari app and extension share a sign-in on the
device. If the extension has local books without a matching owner, it asks
before combining them with the app account.

Readers may sign out at any time without deleting the library stored on that
device. **Delete Account** — available in the Novel Tracker app on iPhone and
iPad, and on the library page in any browser — permanently deletes the Novel
Tracker account together with everything synchronized to it, and removes the
account from the identity provider. For accounts created with Sign in with
Apple, Novel Tracker also revokes its Apple token, so the app stops appearing
under Sign in with Apple in iOS Settings. The library stored in the browser is
retained and can be exported beforehand; the app's own copy is removed when the
account is deleted from the app. Deleted-novel tombstones are retained
for up to 30 days to prevent offline devices from restoring stale records.
After account deletion the server keeps a one-way hash of the random account
identifier, so a device that was offline cannot bring the deleted library back.
It contains no name, email or library data and is separate from API usage counts.
If you signed up before Better Auth, a hash of the login and email is also kept,
so you can create a new account later.

JSON export and import occur only when explicitly initiated by the reader.

On Firefox, local-only use declares no required off-device data collection. If
a reader chooses sign-in, Firefox requests its built-in optional permissions for
authentication information, identifying information, browsing activity,
website activity, and website content before Novel Tracker starts the OAuth and
synchronization flow. Denying that request leaves the reader signed out and the
library local.
