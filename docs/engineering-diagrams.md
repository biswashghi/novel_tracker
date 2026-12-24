# Novel Tracker engineering diagrams

The extension saves a chapter and queues its changes locally, even during a sync request. The signed-in Apple app uses the same library code with its own database. The two libraries exchange changes through the API.

These diagrams follow **Novel Tracker 1.7.0**. For a visual overview see the [system map](platform-architecture.md#system-map). For the reader’s perspective see [novel states](novel-states.md).

| Question | Start here |
| --- | --- |
| Who owns a change? | [1 System context](#1-system-context) · [2 Extension components](#2-extension-components) |
| Why did a bookmark move? | [3 Site adapters](#3-site-adapters) · [4 Chapter capture](#4-chapter-capture) · [5 Library data](#5-library-data) |
| How do cards and alerts work? | [6 Library view](#6-library-view) · [7 Novel lifecycle](#7-novel-lifecycle) · [8 Chapter discovery](#8-chapter-discovery) |
| How do devices converge? | [9 Sign-in](#9-sign-in) · [10 Sync sequence](#10-sync-sequence) · [11 Server writes](#11-server-writes) · [12 PostgreSQL](#12-postgresql) |
| How does a change ship? | [13 Deployment](#13-deployment) · [14 Delivery](#14-delivery) |
| How does a shared chapter reach the widget? | [15 Apple app, share menu and widget](#15-apple-app-share-menu-and-widget) |

## 1 System context

Each browser profile has a library. A reader can save, resume and export without an account. Direct chapter and cover checks can still contact public sites while signed out.

```mermaid
flowchart TB
    Site["Reading sites"] <-->|Pages and public data| Client["Browser extension"]
    Reader([Reader]) -->|Save and resume| Client
    Reader -->|Open Library| App["Apple app<br/>Signed-in library"]
    Client <-->|Read and write| Local[("Browser profile")]
    Client -.->|Sync or lookup| API["Novel Tracker API"]
    App -.->|Sync or lookup| API
    Client -.->|Sign in| Auth["Keycloak"]
    App -.->|Sign in| Auth
    App <-->|Read and write| DB[("SQLite per account")]
    API -->|Fetch signing keys| Auth
    Auth <-->|Federation| IdP["Google or Apple"]
    API <--> PG[("PostgreSQL")]
    classDef remote fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class API,Auth,PG remote
```

Dashed arrows mark account features. Shared checks require a separate setting. The API receives library changes during sync. The chapter lookup sends site and work IDs. Reading duration, appearance and the unread cache stay local. Safari can also pass the last tracked chapter and session to the app through the shared Keychain.

**Trace** · [Manifest](../src/manifest.json) · [App host](../safari-native/LibraryHost.swift) · [Background](../src/background.js) · [Cover lookup](../src/lib/home-cover.js) · [API](../server/index.js) · [Privacy](privacy-policy.md)

## 2 Extension components

Each running copy of `background.js` serializes its own library changes. In the Apple app it runs alongside `options.js` in one web view. In browsers it runs in a separate background context. The popup and library can read the current view directly. The message sender determines which operations are available.

```mermaid
flowchart TB
    Page["content-script.js<br/>Supported reading tab"] -->|Progress or time only| Router
    Popup["popup.js<br/>Preview and save"] -->|Upsert| Router
    UI["options.js<br/>Library and account"] -->|Commands| Router
    Bridge["app-bridge.js<br/>Apple Library tab"] -->|Import queued share| Router
    Router["background.js<br/>Check sender and dispatch"]
    Router -->|Progress, edits and import| Queue
    Router -->|Account and sync| Sync["auth.js + sync-service.js"]
    Router -->|Tracked URL| Time["Reading time queue"]
    Sync -->|Prepare and commit| Queue
    Shortcut["Shortcut or menu"] --> Queue["libraryWrites<br/>One task at a time"]
    Queue --> Store["storage.js + sync-core.js<br/>Apply and queue mutations"]
    Store --> Disk[("storage.local<br/>Browser or app bridge")]
    Time -->|Separate key| Disk
    Disk -.->|Refresh on change| UI
    Disk -.->|Read on open| Popup
    classDef writer fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class Queue,Store writer
```

`createSerialQueue` preserves every submitted write. `createQueuedTask` combines overlapping requests for the same job into a later pass, separately for sync and chapter checks. The library waits 250 ms after changes and defers rendering during an edit. Preferences and onboarding use separate keys. First access can initialize or migrate old library storage.

**Trace** · [Router](../src/background.js) · [App bridge](../safari-native/app-bridge.js) · [Queues](../src/lib/sync-service.js) · [Popup](../src/popup.js) · [Library](../src/options.js) · [Live refresh test](../tests/e2e/library-live-refresh.spec.js)

## 3 Site adapters

One registry drives build-time permissions, runtime parser selection and chapter discovery. In 1.7.0, 39 adapters identify sites, 19 provide chapter discovery and 22 define a home-page cover rule.

```mermaid
flowchart TB
    Site["site.js<br/>Hosts, identity and policy"] --> Registry["src/sites/index.js<br/>SITES"]
    Feed["Optional chapters.js<br/>Public source and parser"] --> Site
    Registry -->|withSiteEntries| Build["scripts/build.mjs"]
    Registry -->|siteForUrl| Manual["readTabMetadata<br/>Manual save"]
    Registry -->|All parsers| Share["scripts/share-page.mjs<br/>iOS share extension"]
    Share --> Metadata
    Registry -->|Source and policy| Poll["Device checks and<br/>server catalog worker"]
    Build -->|Per-site manifest entry| Auto["Automatic injection<br/>on matching HTTPS pages"]
    Auto --> Scripts
    Manual -->|Known site| Scripts["parser-core.js → optional helper<br/>→ matching parser.js"]
    Scripts --> Metadata["page-metadata.js<br/>Generic fields plus site results"]
    Manual -->|Other host| Generic["parser-core.js only"]
    Generic --> Metadata
```

A supported tab loads only its own parser and helpers. The iOS share target bundles all parsers and selects one at runtime. It can read Safari’s current page or try a supported link in a hidden web view. The popup and library derive Auto or Manual from the HTTPS URL and registry match. Site modules supply identity rules to the client and server. When both records resolve to work IDs on the same site, that comparison takes precedence. Otherwise identity checks consider conflicting home pages, URLs and title plus source. The local save path also tries a chapter pattern for likely chapters.

**Trace** · [Adapter guide](../src/sites/README.md) · [Registry](../src/sites/index.js) · [Injection](../src/lib/site-parser-files.js) · [Share bundle](../scripts/share-page.mjs) · [Tracking labels](../src/lib/tracking.js) · [Extractor](../src/lib/page-metadata.js) · [Matching](../src/lib/novel-matching.js) · [Registry tests](../tests/sites.test.mjs)

## 4 Chapter capture

Manual saves can start a library entry. Automatic progress requires a tracked work and a qualifying chapter. This sequence follows a first save and a later page change.

```mermaid
sequenceDiagram
    participant Tab as Reading tab
    participant P as Popup
    participant B as Background
    participant L as Library queue
    participant D as Local storage
    P->>Tab: Read page metadata
    Tab-->>P: Work and chapter fields
    P->>B: Review and send upsert
    B->>L: Match or create
    L->>D: Write index + novel
    L-->>B: Materialized record
    B-->>P: Return saved record
    P->>P: Show save result
    Note over Tab,P: Later navigation on a supported site
    Tab->>Tab: Wait for ready parser
    Tab->>Tab: Apply optional read threshold
    Tab->>B: auto-progress
    B->>L: Check work and chapter
    alt Tracked, chapter-like and changed
        L->>D: Patch + checkpoint
        B->>B: Schedule sync and badge
    else Untracked, unsuitable or unchanged
        L-->>B: Return without writing
    end
```

A first save of a recognized work page sets a resume link without adding a read. The shortcut and context menu call `saveChapterFromPage` directly through the same queue. The content script debounces navigation for 350 ms, skips non-chapters and limits readiness retries. The optional threshold is 85% of the scrollable range or 15 visible seconds when that range is under 200 px.

On Safari, successful chapter saves and progress updates also send last-tracked status to the native handler. Reading time follows an independent path. The tab counts visible reading with recent activity and sends seconds in batches. The background credits a URL only if it matches a current or historical chapter.

**Trace** · [Content script](../src/content-script.js) · [Last tracked](../src/lib/last-tracked.js) · [Save and progress](../src/lib/storage.js) · [Reading time](../src/lib/reading-time.js) · [Threshold tests](../tests/e2e/mostly-read.spec.js) · [Site navigation tests](../tests/e2e/site-progress.spec.js)

## 5 Library data

The same keys live in extension storage or in the app’s SQLite `items` table. The app opens one database per account and keeps authentication outside that table. The diagram shows their logical relationships after a read reconstructs the state. Field registers keep both a value and the information needed to resolve competing edits.

```mermaid
classDiagram
    class LibraryIndex {
        deviceId
        clock
        novelIds
        appliedMutations
        syncAccountSubject
        cursor
    }
    class Mutation {
        mutationId
        deviceId
        novelId
        generation
        type
        clock
        payload
    }
    class AccountSync {
        cursor
        checksum
    }
    class Novel {
        id
        generation
        lifecycle
        headCheckpointId
        deletedAt
        deletedAtMs
    }
    class FieldRegister {
        value
        clock
        serverSequence
        mutationId
    }
    class ChapterEvent {
        id
        url
        label
        source
        readAt
    }
    LibraryIndex "1" *-- "0..*" AccountSync : syncAccounts
    LibraryIndex "1" o-- "0..*" Novel
    LibraryIndex "1" *-- "0..*" Mutation : pendingMutations
    Novel "1" *-- "0..*" FieldRegister : fields
    Novel "1" *-- "0..*" ChapterEvent : chapterHistory
```

- **Storage** uses `novel-tracker:library` and `novel-tracker:novel:<id>`. One set writes the index plus changed records. Obsolete keys are removed afterward. A small edit can still read the whole library and rewrite the pending queue.
- **Ordering** compares hybrid logical clocks by wall time, logical counter and actor ID. Ordinary fields then break ties by server sequence and mutation ID. The latest read wins by event clock and event ID, so revisiting chapter 8 after chapter 12 can move Continue back to 8.
- **History** retains the newest 500 reads and those within 400 days per novel. Once at least 100 older reads qualify, a monotonic `historyFloor` can replace them with a cutoff and count. Replaying events at or below the cutoff cannot recreate them.
- **Linked sources** retain separate histories. `aliasOf` groups records for display. Continue prefers the most recently read chapter across the group. JSON imports merge stated fields and dated reads, then resolve links after matching all records. CSV is export only.

**Trace** · [Browser storage](../src/lib/storage.js) · [SQLite](../safari-native/LibraryStore.swift) · [Merge rules](../src/lib/sync-core.js) · [Linked records](../src/lib/linked-novels.js) · [JSON](../src/lib/backup.js) · [CSV](../src/lib/csv.js) · [Storage tests](../tests/storage.test.mjs)

## 6 Library view

The library counts all non-deleted records before grouping them into cards. Linking two sources preserves both records, so a reader can see one card for two records in the library total.

```mermaid
flowchart TB
    Local[("Browser or app storage")] --> View["getLibraryView"]
    Local --> Cache["Chapter cache and settings"]
    Local --> Duration["Weekly reading time"]
    View -->|Restorable records| Trash["Recently deleted"]
    View -->|Live records| Raw["Individual novels"]
    Raw --> Stats["Streak, chapter totals<br/>and activity heatmap"]
    Duration --> Stats
    Raw --> Releases["Compute unread per source"]
    Cache --> Releases
    Releases --> Group["Group by aliasOf root"]
    Group --> Card["Choose Continue and<br/>combine unread results"]
    Group -->|Apple app, Reading only| Widget["Build widget snapshot<br/>Up to four works"]
    Card --> List["Filter, sort and render cards"]
    List -->|Visible cards| Cover["Optional cover lookup"]
    classDef grouped fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class Group,Card,List grouped
```

Search considers the root and linked records. Filtering and sorting can reuse existing cards. A storage refresh rebuilds them while preserving expanded cards and open histories. The cover loader fetches at most two visible books concurrently and caches misses for the page session.

The widget snapshot starts with up to four active groups sorted by recent reading. The popup also accepts paused groups. A newer last-tracked chapter can appear in the widget before the next sync.

The JSON and CSV exporters read the non-deleted records independently of the visible search results. Heatmap activity comes from checkpoint dates. Reading minutes come from this device’s time reports. A synced chapter can therefore appear on the calendar without adding minutes here.

**Trace** · [Library controller](../src/options.js) · [Widget selection](../src/lib/continue-reading.js) · [Stats](../src/lib/reading-stats.js) · [Sorting](../src/lib/library-sort.js) · [Cover loader](../src/lib/home-cover.js) · [Linked source tests](../tests/e2e/linked-sources.spec.js)

## 7 Novel lifecycle

Reading status and deletion are independent. A completed novel remains in the library. Deletion hides it and retains a record called a tombstone so other devices can apply the removal.

```mermaid
stateDiagram-v2
    state "Active · generation g" as Active
    state "Deleted · generation g" as Deleted
    state "Purged on server" as Purged
    [*] --> Active : First save, g = 1
    [*] --> Waiting : Share on iOS
    Waiting --> Active : Import after sync
    Waiting --> [*] : Deleted since share
    Active --> Deleted : novel.delete
    Deleted --> Active : Restore, g + 1
    Deleted --> Purged : Cleanup after 30 days
    Purged --> Purged : Block purged ID
```

A queued share can update an existing work. If a matching tombstone records a deletion at or after the share time and there is no live match, import skips the share. A deleted record ignores ordinary edits. The restore list requires saved fields and closes 29 days after the delete clock. Each replica computes purge eligibility from its own application time, `deletedAtMs`. The server records purged IDs and removes their log entries. A restore for a missing record does nothing.

The merge function checks generation. During push the server first assigns the current generation to mutations targeting an active canonical record. The generation guard alone therefore cannot guarantee that an old offline edit will be ignored after a restore.

**Trace** · [Restore list and share guard](../src/lib/storage.js) · [Share tests](../tests/app-shared-saves.test.mjs) · [Lifecycle rules](../src/lib/sync-core.js) · [Server normalization](../server/sync-push.js) · [Merge tests](../tests/sync-core.test.mjs)

## 8 Chapter discovery

The alarm checks for due work every 30 minutes where supported. Loading the library requests a pass in both the extension and the Apple app. The app bridge has no browser alarms or notification API. A successful direct check normally lasts six hours. Each pass selects up to 12 works, with at most four per host.

```mermaid
flowchart TB
    Start["Alarm or library open"] --> Due["If enabled, select due sources<br/>Skip completed or dropped groups"]
    Due --> Mode{"Shared checks<br/>enabled?"}
    Mode -->|Yes| Lookup["Authenticated lookup<br/>Send site and work ID pairs"]
    Lookup --> Hit{"Fresh, valid<br/>snapshot?"}
    Mode -->|No| Direct["Direct public request<br/>Respect host cooldown"]
    Hit -->|Miss or failure| Direct
    Hit -->|Yes| Cache[("Device chapter cache")]
    Direct -->|Valid result or gone| Cache
    Direct -->|Failure| Delay["Back off per work or host"]
    Cache --> Compare["Compare with local history<br/>and combine linked sources"]
    Compare --> Badge["Library and browser badge<br/>Count each card once"]
    Compare -->|Apple app| Widget["Widget snapshot"]
    Compare --> Notify["Optional browser alerts<br/>Newly seen unread releases"]
    classDef shared fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class Lookup,Hit shared
```

`POST /v1/chapters/lookup?adaptive=1` reads cached public metadata and renews demand for up to eight days. Separately, the API worker takes an advisory lock, selects a due work on an enabled site, fetches outside a transaction and updates the snapshot and retry schedule. A cold lookup can fall back to a direct request immediately.

For an index containing chapters 8 through 13, a reader who reached 12 and revisits 8 can still have just one new chapter. Publication feeds also account for out-of-order releases. Incomplete feeds can yield “New chapter” without a count. The first successful check for a work is silent. More than three alerts become one summary where notifications are supported.

**Trace** · [Selection and unread logic](../src/lib/new-chapters.js) · [Fetch](../src/lib/chapter-fetch.js) · [Lookup](../server/chapter-catalog.js) · [Worker](../server/chapter-worker.js) · [Alert tests](../tests/chapter-notifications.test.mjs) · [Catalog guide](chapter-catalog.md)

## 9 Sign-in

Chrome and Firefox launch an interactive WebExtension identity flow. Firefox first requests data-sharing permission from the sign-in gesture. Safari can reuse a session from the shared Keychain.

```mermaid
flowchart TB
    Web["Chrome or Firefox<br/>identity API"] --> Flow
    Mac["macOS Safari<br/>Native authorization"] --> Flow
    Flow["Extension starts OAuth with PKCE"] --> Broker["Keycloak<br/>Google or Apple"]
    Broker --> Callback["Check callback state<br/>Exchange code with verifier"]
    Callback --> Switch{"Local data and a<br/>different prior subject?"}
    Switch -->|Yes| Pending["Pending account"]
    Pending -->|Cancel| Stop["Discard pending session"]
    Pending -->|Confirm| Active
    Switch -->|No| Active["Active extension session"]
    Native["Apple app on iOS or macOS<br/>AppAccount starts PKCE"] --> Broker
    Broker -->|App callback| Verify["App checks state<br/>and exchanges code"]
    Verify --> Key[("Shared Keychain")]
    Key <-->|Safari session| Active
    Key -->|Matching subject| App["App library session"]
    App -->|Bearer token| API
    Active -->|Bearer token| API["Versioned API"]
```

The switch prompt belongs to explicit token activation. Google and Apple sign-ins can have separate subjects even with the same email. Safari also reconciles shared sessions on status and token reads. The app owns the session on iOS. Both app platforms use `AppAccount.swift` for native sign-in and the library bridge for shared-session access. A transient token refresh error preserves the session. A refused refresh can clear it. The extension uses native messaging for allowlisted API and issuer requests on Safari and browser `fetch` elsewhere. The Safari handler also stores the last tracked chapter for the app.

Signing out keeps the browser library and hides the app library. `DELETE /v1/account/data` clears the five subject-scoped sync tables. `DELETE /v1/account` also handles Apple revocation when applicable and removes the Keycloak identity. Deletion through the extension leaves its local books intact. Deletion through the Apple app also removes that account’s local database and pending iOS shares. These operations can fail independently.

**Trace** · [Auth](../src/lib/auth.js) · [Platform selection](../src/lib/auth-platform.js) · [Safari handler](../safari-native/SafariWebExtensionHandler.swift) · [App account](../safari-native/AppAccount.swift) · [Shared stores](../safari-native/SharedStores.swift) · [Identity admin](../server/identity-admin.js) · [Safari tests](../tests/auth-safari.test.mjs)

## 10 Sync sequence

A save schedules sync after three quiet seconds. Browser triggers include startup, installation, account actions, manual sync and a 15-minute alarm. The app also requests sync on library load, app activation and, on iOS, before suspension. Signed-out runs record local-only status and skip the network.

```mermaid
sequenceDiagram
    participant L as Library queue
    participant S as Sync service
    participant C as Sync client
    participant A as Fastify API
    S->>L: Prepare account and cursor
    L-->>S: Initial state
    S->>C: Pull
    loop Until hasMore is false
        C->>A: GET /v1/sync?cursor=…
        A-->>C: Mutations, cursor and hasMore
    end
    C-->>S: Merged pages
    S->>L: Replay new saves and commit
    L-->>S: State and pending work
    opt Pending mutations after pull
        S->>C: Push
        loop Batches of at most 500
            C->>A: POST /v1/sync/mutations
            A-->>C: Acks, rejects, mappings, state if changed
        end
        C-->>S: State and pending work
        alt Canonical state returned and queue drained
            S->>L: Replay saves and mark synced
        else Confirmation needed
            S->>L: Replay new saves and commit
            S->>C: Pull again from saved cursor
            C->>A: GET /v1/sync from cursor
            A-->>C: Remaining pages
            C-->>S: Confirmed state
            S->>L: Replay saves and mark synced
        end
    end
```

**Account changes.** The extension can reuse a remembered cursor and skip requeuing a matching library checksum. When linking requires an upload, `prepareSyncForAccount` queues fields separately from checkpoints. Each checkpoint keeps the original read clock, so relinking preserves calendar dates. The Apple app selects an account-specific store.

**Concurrency.** Network calls run outside `libraryWrites`. At commit, `mergeSyncResult` reads storage again, identifies pending IDs absent from the starting state and replays those writes using any canonical ID mappings. A pull with no pending work completes immediately. A successful account sync remembers a cursor and library checksum for that subject.

**Recovery.** The sync client retries a 401 once with a refreshed token. It removes acknowledged and explicitly rejected mutations, reports rejections in sync metadata and retains unanswered mutations for a later run. A failed request leaves the latest saved state available for retry. A “synced” status can coexist with newly queued work or a rejection warning.

**Trace** · [Orchestration](../src/lib/sync-service.js) · [App lifecycle](../safari-native/LibraryViewController.swift) · [Client](../src/lib/sync-client.js) · [Commit logic](../src/lib/storage.js) · [Queue tests](../tests/sync-service.test.mjs) · [Client tests](../tests/sync-client.test.mjs)

## 11 Server writes

Fastify validates the API version header when present, verifies the bearer token against Keycloak keys and applies a per-subject rate limit. The push route accepts up to 500 mutations per transaction. Each mutation has an 8 KiB JSON limit.

```mermaid
flowchart TB
    Begin["Begin transaction<br/>Lock account and state row"] --> Clean["Purge expired tombstones<br/>Validate batch items"]
    Clean -->|Invalid| Reject["Record explicit rejection"]
    Clean -->|Valid| Resolve["Resolve device mapping<br/>or match canonical work"]
    Resolve --> Seen{"Receipt exists?"}
    Seen -->|Yes| Ack["Acknowledge duplicate"]
    Seen -->|No| Limits{"Field, floor and<br/>novel limits pass?"}
    Limits -->|No| Reject
    Limits -->|Yes| Receipt["Record receipt and mapping"]
    Receipt -->|Purged ID| Skip["Acknowledge without applying"]
    Receipt -->|Other ID| Apply["Set sequence and generation<br/>Clamp clock, then merge"]
    Apply --> Finish["Persist batch and commit"]
    Skip --> Finish
    Ack --> Finish
    Reject --> Finish
    classDef skipped fill:#fff4dc,stroke:#bb893d,color:#5e401a
    class Reject,Ack,Skip skipped
```

The browser and the Apple app submit the same mutation format. A mapping uses subject, device ID and local novel ID. The branches describe individual items. SQL writes are batched and a transaction error rolls them back together. A push includes canonical state when it appended mutations. If the client only receives receipts, it still applies returned ID mappings.

A pull reads the sequence, log floor and page in one SQL snapshot. A cursor below the retained floor switches to `snapshot-pull.js`, which emits ordinary mutations for whole novels in ID order. The final page returns a numeric cursor so later requests resume the log. Regular pages hold up to 1,000 mutations. Snapshot pages can exceed that to finish a novel.

**Trace** · [Routes and cleanup](../server/index.js) · [Push transaction](../server/sync-push.js) · [Snapshot pages](../server/snapshot-pull.js) · [Clock policy](../src/lib/sync-policy.js) · [Snapshot tests](../tests/snapshot-pull.test.mjs) · [API contract](sync-api.md)

## 12 PostgreSQL

The API stores each account’s canonical library as JSONB. The app’s SQLite database is a separate local replica. The lines show logical joins on matching keys. The migrations declare primary keys without foreign-key cascades. Composite primary keys include every attribute marked PK.

```mermaid
erDiagram
    sync_states ||..o{ sync_mutations : subject
    sync_states ||..o{ sync_mutation_receipts : subject
    sync_states ||..o{ novel_id_mappings : subject
    sync_states ||..o{ purged_novel_ids : subject
    sync_states {
        text subject PK
        jsonb state
        timestamptz updated_at
        bigint sequence
        bigint log_floor_sequence
    }
    sync_mutations {
        text subject PK
        text mutation_id PK
        bigint sequence
        jsonb mutation
        timestamptz created_at
    }
    sync_mutation_receipts {
        text subject PK
        text mutation_id PK
        timestamptz created_at
    }
    novel_id_mappings {
        text subject PK
        text device_id PK
        text local_novel_id PK
        text canonical_novel_id
        timestamptz created_at
    }
    purged_novel_ids {
        text subject PK
        text canonical_novel_id PK
        timestamptz purged_at
    }
```

The cleanup task trims old changes and receipts on a 30-day horizon and advances the log floor when it truncates the log. Purged IDs have their own table. Four other application tables have no subject column.

| Table | Primary key | Purpose |
| --- | --- | --- |
| `chapter_catalog` | site, work_id | Public snapshot, expiry, verification, next check and failures |
| `chapter_site_limits` | site | Per-site cooldown and failure count |
| `api_client_usage` | api_version, client_version, client_platform | Request count and first and last seen times for authenticated usage |
| `schema_migrations` | version | SQL checksum and application time |

The client sends API version, client version and platform headers. The iOS app reports `safari-ios-app`. The Mac app and Safari extension report `safari`. The usage ledger excludes account IDs, devices, tokens and library data. Keycloak manages its own tables.

**Trace** · [Migration runner](../server/migrations.js) · [SQL definitions](../server/migrations/) · [Client identity](../src/lib/api-client-identity.js) · [Version headers](../src/lib/api-version.js) · [Installed-client contracts](api-versions.json) · [Integration tests](../tests/server-sync-api.test.mjs)

## 13 Deployment

The production Compose stack puts the API and Keycloak on the external `vps-edge` network and a private network. PostgreSQL joins only the private network. Shared Caddy receives public HTTPS traffic. Blue nodes run on the production host.

```mermaid
flowchart TB
    Browser["Chrome, Edge or Firefox"] -->|HTTPS| Edge
    Apple["Safari extension or Apple app"] -->|Native HTTPS| Edge
    Edge["Shared Caddy"]
    Edge -->|API domain| API["novel-api:3000<br/>Fastify + in-process catalog worker"]
    Edge -->|Auth domain| KC["novel-auth:8080<br/>Keycloak"]
    API -->|Public sources| Sites["Chapter sites"]
    API -->|Library and catalog| PG
    KC -->|Identity data| PG[("PostgreSQL 17<br/>Persistent volume")]
    PG -->|Scheduled dump| Backup["Checksummed backup"]
    Backup -->|Restore test| Verify["Isolated PostgreSQL"]
    KC <-->|Identity federation| Providers["Google or Apple"]
    Backup -.->|Optional copy| Remote["Offsite storage"]
    classDef host fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class Edge,API,KC,PG,Backup,Verify host
```

The API runs migrations before listening. `/health` reports liveness and release identity. `/ready` checks database availability. Systemd timers schedule database dumps, restore verification and Apple secret rotation. The deployment script checks the stack through Caddy and the public route, and attempts rollback on failure.

**Trace** · [Base Compose](../compose.yml) · [Production overrides](../compose.production.yml) · [Caddy template](../deploy/novel-tracker.caddy.template) · [Deploy script](../scripts/remote/deploy-production.sh) · [Restore test](../scripts/verify-backup.sh) · [Operations](operations.md)

## 14 Delivery

The PR gate validates packages and API integration. A push to main starts separate workflows for store releases and API images. Store publication and production deployment each have their own approval path.

```mermaid
flowchart TB
    PR["Pull request"] --> Checks["Tests, contracts and package builds<br/>API scan and integration"]
    Checks --> Gate["PR Gate"]
    Gate -->|Merge| Main["Push to main"]
    Main -->|Untagged package version| Packages["Chrome and Firefox ZIPs<br/>Safari project with app, widget and share targets"]
    Main -->|Every push| Image["Build API image<br/>Pin digest and scan"]
    Packages --> Manifest["Bind packages and reviewed<br/>listings to commit"]
    Manifest --> Approve["Production approval"]
    Approve --> Stores["Chrome Web Store · Firefox AMO<br/>macOS and iOS via App Store Connect"]
    Stores -->|All publish jobs succeed| Tag["Version tag and GitHub release"]
    Image --> Regression["Test exact image<br/>on clean stack"]
    Regression -->|Manual dispatch on main| Deploy["Production approval<br/>Verify successful build and digest"]
    Deploy --> VPS["Deploy tested image to VPS"]
    classDef server fill:#e9f0fb,stroke:#5375a4,color:#16395f
    class Image,Regression,Deploy,VPS server
```

`package.json` supplies the release version. Apple additionally uses `git rev-list --count HEAD` for its build number. PR packages append a CI run number to the numeric version and Chrome adds a readable PR name. PRs never upload to stores.

Chrome uses a module service worker. Firefox uses a module background script. Safari bundles the worker with esbuild and adds native messaging. The Safari packaging script generates a temporary project. `apple-app-targets.rb` wires up shared Swift files, widgets on both Apple platforms and the iOS share extension. These targets inherit the extension version and build number. Listing assets come from `store-assets/`. A separate scheduled workflow samples live site layouts.

**Trace** · [Build](../scripts/build.mjs) · [Safari packaging](../scripts/package-safari.sh) · [Apple targets](../scripts/apple-app-targets.rb) · [PR checks](../.github/workflows/pr.yml) · [Store release](../.github/workflows/release.yml) · [API deploy](../.github/workflows/deploy.yml) · [Live sites](../.github/workflows/live-site-check.yml) · [Release guide](release.md)

## 15 Apple app, share menu and widget

Safari and the Apple Library tab are independent sync clients. Signed-in readers can use the iOS share menu even with the extension turned off. A shared chapter can appear in the widget before it reaches the library.

```mermaid
sequenceDiagram
    participant X as Safari extension
    participant S as iOS Share
    participant K as Keychain
    participant L as App library
    participant A as Sync API
    participant W as Widget
    X->>K: Update last tracked
    X->>A: Sync browser library
    S->>K: Queue share and update last tracked
    L->>A: Sync before importing
    A-->>L: Sync succeeds
    L->>K: List pending shares
    K-->>L: Chapters with original read times
    loop Each queued save
        L->>L: Save in SQLite
        L->>K: Remove processed item
    end
    opt Shares were waiting
        L->>A: Sync again
    end
    L->>K: Publish snapshot on change
    W->>K: Read snapshot for current account
    K-->>W: Account items and recent chapter
    W->>L: Open selected item by ID
```

The share menu queues up to 100 chapters per account. The app imports them oldest first after a successful sync. It uses `library-save-shared` with the original read time and removes each processed item. A failed initial sync leaves the queue intact.

`LibraryHost` serves the extension’s library page and background code in one web view. `app-bridge.js` translates browser calls to Swift. The app writes an account-scoped snapshot to the shared Keychain. The widget checks the account, incorporates a newer tracked chapter and opens an item by ID. The app resolves the destination URL from the snapshot.

**Trace** · [App bridge](../safari-native/app-bridge.js) · [Share menu](../safari-native/Share/ShareViewController.swift) · [Pending saves](../safari-native/SharedSaves.swift) · [Widget snapshot](../safari-native/ReadingSnapshot.swift) · [Widget](../safari-native/Widget/NovelTrackerWidget.swift) · [Deep links](../safari-native/AppLink.swift) · [App tests](../tests/app-shared-saves.test.mjs)
