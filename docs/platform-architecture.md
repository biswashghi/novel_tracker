# Platform architecture

Novel Tracker keeps reading behavior independent of the browser that hosts it.

## System map

Novel Tracker runs in the browser extension, the Apple app and the cloud.
On Apple devices the app and Safari extension share a Keychain access group.

![System map: the browser extension on top, the shared keychain below it, the Apple app at the bottom, and the cloud beside them, with arrows for what each part passes on](system-map.svg)

The extension and the app each hold their own copy of the library. They
exchange library changes through the sync API. The Keychain also lets the
widget show a recently tracked chapter while the app is waiting to sync.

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

The browser and Apple app run separate copies of the same library and sync
code. Each copy has its own queue and local store. The [engineering diagrams](engineering-diagrams.md)
trace the messages, storage keys and network requests for each workflow.

```mermaid
flowchart TB
  Tab["Reading tab<br/>Site parser and content script"] -->|Progress| Browser
  Popup["Popup and library page"] -->|Commands| Browser
  App["Apple Library tab<br/>options.js in WKWebView"] --> Bridge["app-bridge.js"]
  Bridge -->|In-page commands| Embedded
  Browser["Browser background.js"] -->|storage.local| Profile[("Browser profile")]
  Embedded["Embedded background.js"] -->|Bridge to LibraryHost| SQLite[("SQLite per account")]
  Browser --> Shared
  Embedded --> Shared
  Shared["Shared implementation per client<br/>storage.js and sync-service.js"]
  Shared --> Core["sync-core.js<br/>Identity, fields and dated reads"]
  Shared --> Client["sync-client.js and auth.js<br/>Platform HTTP adapter"]
  Client -->|Bearer token| API["Fastify API<br/>Sync, lookup and deletion"]
  Client -->|OAuth| Auth["Keycloak"]
  API -->|Canonical merge| Core
  API --> DB[("PostgreSQL")]
  API -->|Signing keys| Auth
  classDef common fill:#e9f0fb,stroke:#5375a4,color:#16395f
  class Shared,Core,Client common
```

The shared domain receives plain JavaScript objects. Platform adapters can
change independently of the merge rules and persisted data model.

## Shared domain

`sync-core.js`, `sync-policy.js`, and the state transformations in
`sync-client.js` implement novel identity, mutations, Hybrid Logical Clocks,
deterministic merging, and history without Chrome, Firefox, or Safari API calls.
They operate on plain data and can be used unchanged by every client.

The extension uses `src/lib/auth.js` for PKCE, callback validation, token
exchange, refresh and account switching. The Apple app starts sign-in through
`AppAccount.swift` and shares the resulting session through the Keychain.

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
