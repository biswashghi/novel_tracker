# Platform architecture

Novel Tracker keeps reading behavior independent of the browser that hosts it.

## System map

```mermaid
flowchart TB
  subgraph Presentation["Outward-facing presentation layers"]
    Popup["Extension popup<br/>save and inspect progress"]
    Library["Library/options page<br/>manage, import, export, sync"]
    Content["Content scripts<br/>automatic chapter detection"]
    SafariApp["Safari containing app<br/>iOS sign-in, installation, permissions"]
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
    Keycloak["Keycloak<br/>Google OIDC federation"]
    Postgres["PostgreSQL<br/>cloud state and mutation audit"]
  end

  Popup --> Background
  Library --> Background
  Content --> Parsers --> Background
  SafariApp -. hosts .-> SafariNative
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
keychain group whenever its library changes, plus the chapter the extension
tracked last if that is newer. No snapshot means signed out. A tap opens
`noveltracker://continue?id=…`, which the app resolves against its own snapshot,
so a link from elsewhere can't choose the address.

### Share menu

`ShareViewController` is an iOS-only target. In Safari, iOS runs `share-page.js`
in the page and passes on the result. `scripts/share-page.mjs` builds that file
from the site registry's parsers, so a new site works here too. When only a
link is shared, `ChapterReader.swift` opens it in a hidden web view, on the
registry's hosts only, and runs the same file once the chapter's text is on the
page. The share menu can't open the library, so each save waits as its own keychain item
(`SharedSaves.swift`). The app's page adds them before it syncs, through the same
save as the toolbar shortcut, clocked at the time of sharing: a late one never
overrules a newer bookmark or edit.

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
