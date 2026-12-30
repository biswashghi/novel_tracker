# Platform architecture

The browser extension, Apple app and [Kindle web library](kindle.md) share
library rules. Where those rules run determines which copy of the library a
reader sees and when an edit reaches other devices.

## System map

![The extension and Apple app sync local copies through the versioned API. The Kindle browser sends forms to Fastify, which reads and updates the same account in PostgreSQL.](system-map.svg)

- **Extension** — Each browser profile can save and edit offline. Signing in
  enables sync.
- **Apple app** — The Library tab uses the extension’s code with a separate
  SQLite database per account. Safari and the app sync as separate devices.
  Their shared Keychain lets the widget show a recent chapter before sync.
- **Kindle** — The e-ink browser displays HTML from
  [`/kindle`](https://api.novel.bghimire.com/kindle). Fastify reads the
  signed-in account on each library request. An edit needs a connection.
  Other devices see it on their next sync.

### What the shared keychain holds

Only the Safari extension and the Apple app use it. Chrome, Edge and Firefox keep
the sign-in in browser storage and need none of the rest: the bookmark itself is
in the library copy on every platform.

| Item | Written by | Read by |
| --- | --- | --- |
| **Last chapter**: the one most recently tracked or shared, removed when the account signs out | Safari extension, share menu | Home tab, widget |
| **Snapshot** of the widget list for one account (`ReadingSnapshot`) | Library tab | Widget; the app, to open the novel you tap in the widget |
| **Queued shares** awaiting import, up to 100 per account (`SharedSave`) | Share menu | Library tab, which adds each one and then removes it |
| **Extension on** (`ExtensionStateStore`) | Safari extension whenever it contacts the app's native code; the app, from what iOS reports | Share menu |
| **Sign-in**: the one session (`SharedSession`) | App and Safari extension; either can clear it | App, Safari extension, share menu, widget (to check the account) |

- Before iOS 26.2, iOS doesn't tell the app whether the extension is on, so
  switching it off goes unnoticed.
- On iPhone and iPad, sign-in happens in the app. On a Mac the extension can
  also start it.

## Code layers

The arrows show which code each runtime uses. Blue boxes show code used by both
the installed clients and Fastify. The shared modules operate on plain
objects and leave storage, authentication, HTTP and rendering to their callers.

```mermaid
flowchart TB
  Browser["Extension<br/>Popup, library, background"] --> Local
  App["Apple Library tab<br/>WKWebView<br/>app-bridge.js"] --> Local
  Local["Local library and sync<br/>options.js · storage.js<br/>sync-service.js"]
  Kindle["Kindle browser<br/>HTML links and forms"] -->|HTTPS| Web["Fastify · server/kindle<br/>Routes, sessions and HTML"]
  Local -->|storage.local| Disk[("Browser profile or<br/>LibraryHost + SQLite")]
  Local --> Rules
  Web --> Rules
  Web -->|SQL and transactions| PG[("PostgreSQL")]
  Rules["Shared modules in src/lib"]
  Rules --> Read["library-view.js<br/>library-query.js<br/>Group, filter and sort"]
  Rules --> Edit["library-fields.js<br/>library-edits.js<br/>Validate and plan edits"]
  Rules --> Sync["sync-core.js<br/>Materialize records<br/>Create mutations"]
  classDef common fill:#e9f0fb,stroke:#5375a4,color:#16395f
  class Rules,Read,Edit,Sync common
```

The grouped view is temporary. Linked sources retain their individual IDs,
bookmarks and histories. The [library view diagram](engineering-diagrams.md#6-library-view)
shows which records each screen selects. The [edit paths](engineering-diagrams.md#17-library-edits)
show where a proposed change becomes a timestamped mutation.

## Shared domain

`sync-core.js`, `sync-policy.js`, and the state transformations in
`sync-client.js` implement novel identity, mutations, Hybrid Logical Clocks,
deterministic merging, and history without Chrome, Firefox, or Safari API calls.
They operate on plain data and can be used unchanged by every client.

The extension uses `src/lib/auth.js` for PKCE, callback validation, token
exchange, refresh and account switching. The Apple app starts sign-in through
`AppAccount.swift` and shares the resulting session through the Keychain.

### Kindle web library

[Phone approval](engineering-diagrams.md#16-kindle-pairing) establishes a
server-side session. The browser only needs a cookie, links and forms.
Fastify runs the shared JavaScript and renders the shelf and book details.
**Open** visits the original site, where the Kindle has no extension to
track reading. **Read** uses the [isolated Lightpanda renderer](kindle.md#where-the-reader-gets-its-data)
to deliver an entire chapter. Page turns stay local. Advancing to the next
chapter requires a connection and saves the new bookmark on success.
**Remember this Kindle** stores a hash of the session cookie, the account
identifier and timestamps in PostgreSQL so sign-in survives API restarts.

The Kindle routes read the account’s canonical state and existing chapter
snapshots. Saves check the form against the locked account state before
using the [same mutation writer as sync](engineering-diagrams.md#11-server-writes).
There is no Kindle replica, offline queue or separate library schema.

## Novel states

[Novel states](novel-states.md) has the state diagrams: an overview of how a novel is
saved, deleted and removed, then its place, status, card, new chapters and sync.

## Platform boundary

`src/lib/extension-api.js` is the narrow WebExtension API compatibility layer.
`src/lib/auth-platform.js` selects one of two interactive authorization
adapters:

- Chrome and Firefox use the WebExtension `identity` API.
- macOS Safari asks its native app extension to present
  `ASWebAuthenticationSession` and return the verified callback.
- On iOS/iPadOS, the containing app presents `ASWebAuthenticationSession` when
  the reader signs in. The Safari extension imports the resulting session from a
  shared Keychain access group because an extension process has no dependable
  presentation window.

`src/lib/platform-http.js` provides a separate outbound HTTP port. Chrome and
Firefox use `fetch`; Safari sends allowlisted HTTPS requests through its native
extension because Safari may reject extension-origin calls to authentication
and API hosts. Neither adapter can read or merge the library.

## Generated Safari application

Apple's converter generates the Xcode application and extension targets. The
generated Swift sources are placeholders, so the release script replaces the
app controller and extension handler with maintained implementations under
`safari-native/`, adds the callback URL scheme, and configures shared Keychain
entitlements.

### Library in the app

Signed-in readers get the library page inside the app on iPhone, iPad and Mac.
The app has no copy of the page: `LibraryHost` serves the files of the Safari
extension embedded in the same app to a web view, under
`novel-tracker-app://library/`. `safari-native/app-bridge.js` stands in for the
WebExtension API there and `background.js` runs in the same page, so storage,
sync and merge rules are the shared ones.

- The app and Safari sync as separate devices through the same account.
  Without an account the app shows a sign-in prompt.
- Each account has its own SQLite database in Application Support. The app
  keeps the session in the shared Keychain and in memory in the web view.
- The page can request only the API, the identity provider and the hosts in the
  extension's `host_permissions`, and only scripts from the app itself run.

### Widget

The Continue reading widget reads a small snapshot the app writes to the shared
keychain group whenever its library changes, plus the chapter last tracked by the
extension or saved from the share menu if that is newer. The snapshot carries its
account: signing out, or into another account, hides and deletes it. Until a matching snapshot is available, the widget
shows its signed-out view. A tap opens
`noveltracker://continue?id=…`, which the app resolves against its own snapshot,
so a link from elsewhere can't choose the address.

### Share menu

`ShareViewController` is an iOS-only target. In Safari, iOS runs `share-page.js`
in the page and passes on the result. `scripts/share-page.mjs` builds that file
from the site registry's parsers, so a new site works here too. When only a
link is shared, `ChapterReader.swift` opens it in a hidden web view, on the
registry's hosts only, and runs the same file once the chapter's text is on the
page. The share menu can't open the library, so each save waits as its own keychain item
(`SharedSaves.swift`). The app's page adds them once a sync has succeeded, then
syncs again: a save carries the novel's notes, tags, rating and status, which
must be current first. It uses the same save as the toolbar shortcut, clocked at
the time of sharing, so a late one never overrules a newer bookmark or brings back
a novel deleted since.

`scripts/apple-app-targets.rb` adds these sources and the widget and share
targets to the converter's project.

`npm run package:safari` always converts into a temporary directory and emits a
versioned Xcode-project ZIP under `release/`. This prevents regeneration from
overwriting developer-team, signing, or other local settings in an existing
Xcode project.

The Safari handler accepts OAuth, session, last-tracked and account HTTP
messages. `NativeHTTP.swift` limits those requests to the API and issuer.
The app has an additional bridge for storage, widget snapshots, pending shares
and public site requests. `LibraryHost.swift` checks the extension manifest’s
host permissions for those site requests. Both clients use the same JavaScript
for sync and conflict resolution.
