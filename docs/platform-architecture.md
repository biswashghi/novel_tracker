# Platform architecture

Novel Tracker keeps reading behavior independent of the browser that hosts it.

## System map

There are three areas: the browser extension, the Apple app and the cloud. On
Apple devices a shared keychain sits between the extension and the app.

![System map: the browser extension on top, the shared keychain below it, the Apple app at the bottom, and the cloud beside them, with arrows for what each part passes on](system-map.svg)

The extension and the app each hold their own copy of the library. Library
changes travel between them through the cloud, never through the keychain, so
without an account the two don't meet.

### What the shared keychain holds

Only the Safari extension and the Apple app use it. Chrome, Edge and Firefox keep
the sign-in in browser storage and need none of the rest: the bookmark itself is
in the library copy on every platform.

| Item | Written by | Read by |
| --- | --- | --- |
| **Last chapter**: the one most recently tracked or shared | Safari extension, share menu | Home tab, widget |
| **Novel list**: what the widget shows, for one account (`ReadingSnapshot`) | Library tab | Widget; the app, to open the novel you tap in the widget |
| **Chapters waiting**: shared chapters not yet in the library, 100 at most (`SharedSave`) | Share menu | Library tab, which adds each one and then removes it |
| **Extension on** (`ExtensionStateStore`) | Safari extension whenever it contacts the app's native code; the app, from what iOS reports | Share menu |
| **Sign-in**: the one session (`SharedSession`) | App and Safari extension; either can clear it | App, Safari extension, share menu, widget (to check the account) |

- Before iOS 26.2, iOS doesn't tell the app whether the extension is on, so
  switching it off goes unnoticed.
- On iPhone and iPad, sign-in happens in the app. On a Mac the extension can
  also start it.

## Code layers

The extension and the app's Library tab run the same JavaScript, in these layers.

```mermaid
flowchart TB
  subgraph Presentation["Outward-facing presentation layers"]
    Popup["Extension popup<br/>save and inspect progress"]
    Library["Library/options page<br/>manage, import, export, sync"]
    Content["Content scripts<br/>automatic chapter detection"]
    AppLibrary["Apple app Library tab<br/>the same library page"]
  end

  subgraph Application["Application services and ports"]
    Background["Background message handlers"]
    SyncService["Sync service<br/>pull → push → confirm pull"]
    Auth["OAuth service<br/>PKCE, state, tokens, accounts"]
    SyncClient["Transport-neutral sync client"]
  end

  subgraph Domain["Shared business domain"]
    Novel["Novel state<br/>lifecycle, generation, LWW fields"]
    History["Chapter history<br/>append-only ChapterEvent set"]
    Mutation["Mutation log<br/>UUID idempotency"]
    Clock["Hybrid Logical Clock<br/>deterministic ordering"]
    Merge["Merge policy<br/>remove-wins + field LWW"]
    Identity["Novel identity matching<br/>canonical deduplication"]
  end

  subgraph Adapters["Platform and backend adapters"]
    ExtensionAPI["WebExtension adapter<br/>storage, tabs, scripting, alarms"]
    AuthPlatform["Interactive-auth adapter<br/>WebExtension or Safari native PKCE"]
    HTTPPlatform["HTTP transport adapter<br/>browser fetch or Safari native message"]
    Parsers["Site parser adapters<br/>Royal Road, Chikari, etc."]
    SafariNative["Safari native adapter<br/>OAuth, shared Keychain, URLSession"]
    API["Novel Tracker API<br/>sync, account deletion"]
    Keycloak["Keycloak<br/>Google and Apple sign-in"]
    Postgres["PostgreSQL<br/>cloud state and mutation audit"]
  end

  Popup --> Background
  Library --> Background
  Content --> Parsers --> Background
  AppLibrary --> Background
  Background --> SyncService
  Background --> Auth
  SyncService --> SyncClient
  Background --> ExtensionAPI
  SyncService --> ExtensionAPI
  Auth --> ExtensionAPI
  Auth --> AuthPlatform
  Auth --> HTTPPlatform
  SyncClient --> HTTPPlatform
  AuthPlatform --> SafariNative
  HTTPPlatform --> SafariNative
  HTTPPlatform --> API
  HTTPPlatform --> Keycloak
  SafariNative --> API
  SafariNative --> Keycloak
  API --> Postgres
  API --> Keycloak
  SyncService --> Novel
  SyncClient --> Mutation
  Merge --> Novel
  Merge --> History
  Merge --> Mutation
  Merge --> Clock
  Merge --> Identity
```

Arrows crossing into the shared domain carry plain objects rather than browser
objects, HTTP responses, or native types. Platform adapters may change without
changing the merge rules or persisted domain model.

## Shared domain

`sync-core.js`, `sync-policy.js`, and the state transformations in
`sync-client.js` implement novel identity, mutations, Hybrid Logical Clocks,
deterministic merging, and history without Chrome, Firefox, or Safari API calls.
They operate on plain data and can be used unchanged by every client.

OAuth protocol behavior is also shared in `src/lib/auth.js`: PKCE generation,
state validation, token exchange, refresh, account switching, and persisted
session state do not depend on a particular browser.

## Novel states

![State diagram of a novel: how it enters the library, the four parts of its state that change independently while it is there, and how it is deleted, restored and removed](novel-states.svg)

- **Place:** the most recent read is the bookmark, even when it is an earlier
  chapter. Saving a novel's own page records no chapter.
- **Status:** starts as Reading unless the reader picks another when saving.
  Reading a chapter doesn't change it.
- **Card:** a linked novel is shown on another novel's card (`aliasOf`), for one
  work read on several sites.
- **New chapters:** not synced. A novel stays Not checked when its site has no
  chapter list the app can read. After a restore it is checked again.
- **Deleted:** the novel keeps its details for 30 days so it can be restored.
  Restore is offered for 29, so it never reaches a server that has already
  removed the novel. Each restore raises the novel's `generation`, which stops
  changes made before the delete from applying to it. Saving a deleted novel
  again makes a new one.
- **Waiting to be added:** see [Share menu](#share-menu). If the novel is already
  in the library, the shared chapter is added to it.

Title, notes, tags, rating and cover are details, not states. **Auto** and
**Manual** describe the site, not the novel.

## Platform boundary

`src/lib/extension-api.js` is the narrow WebExtension API compatibility layer.
`src/lib/auth-platform.js` selects one of two interactive authorization
adapters:

- Chrome and Firefox use the WebExtension `identity` API.
- macOS Safari asks its native app extension to present
  `ASWebAuthenticationSession` and return the verified callback.
- On iOS/iPadOS, the containing app presents `ASWebAuthenticationSession` on
  first launch. The Safari extension imports the resulting session from a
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

- The app is one more synced device, not a view of Safari's storage: the two
  meet through the account. Without an account the app shows a sign-in prompt.
- Each account has its own database in Application Support, so two accounts can
  never merge. Tokens are not in it; the shared keychain holds the only session.
- The page can request only the API, the identity provider and the hosts in the
  extension's `host_permissions`, and only scripts from the app itself run.

### Widget

The Continue reading widget reads a small snapshot the app writes to the shared
keychain group whenever its library changes, plus the chapter last tracked by the
extension or saved from the share menu if that is newer. The snapshot carries its
account: signing out, or into another account, hides and deletes it. No snapshot
means signed out. A tap opens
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
the time of sharing, so a late one never overrules a newer bookmark.

`scripts/apple-app-targets.rb` adds these sources and the widget and share
targets to the converter's project.

`npm run package:safari` always converts into a temporary directory and emits a
versioned Xcode-project ZIP under `release/`. This prevents regeneration from
overwriting developer-team, signing, or other local settings in an existing
Xcode project.

The native boundary exposes only OAuth authorization, shared-session
read/write/clear, and HTTPS requests restricted to the Novel Tracker Keycloak
and API hosts. Tokens are stored in the Keychain with this-device-only
accessibility. Sync sequencing, conflict resolution, and novel behavior remain
in the shared JavaScript domain and application layers.
