# Novel states

These diagrams follow one novel through the extension and Apple app. See the
[engineering diagrams](engineering-diagrams.md) for the implementation.
A saved novel has a place, a reading status, a card, a chapter-check status
and a sync status. Diagrams 2 to 6 show how each one changes.

A blue box is a state, and the yellow label on an arrow is what
happened to move the novel along it. Text in `[brackets]` must also be true. An
arrow to or from a grey group applies to every state inside.

## 1. From saved to removed

![Overview state diagram](novel-states/1-overview.svg)

- For **Queued in Keychain**, see [Share menu](platform-architecture.md#share-menu).
  A chapter of a novel already in the library is added to that novel instead. If
  the novel was deleted after the chapter was shared, the chapter is dropped.
- A **deleted** novel keeps its details and ignores ordinary edits. A
  restored novel comes back as it was. Saving a deleted novel again makes a new one.
- An **offline edit** made before deletion can still apply if it arrives after
  a restore. The newer edit of each field wins.
- The restore window closes 29 days after the recorded deletion time. Each
  replica can purge a tombstone 30 days after it applies the deletion.

## 2. Place of the most recent read

![Place state diagram](novel-states/2-place.svg)

- The bookmark is the most recent read, even when it is an earlier chapter.
  A shared chapter keeps the time it was shared. Linking a different account
  preserves the timestamps of existing reads.
- On a supported site, opening a chapter counts as reading it. With **Count a
  chapter once I've read most of it** on, it counts at 85% of the scrollable range, or after
  15 visible seconds when that range is under 200 pixels. Elsewhere the reader saves each chapter.
- Once at least 100 reads fall outside both the latest 500 and the last 400 days,
  a history update can replace those older reads with a count.

## 3. Reading status

![Status state diagram](novel-states/3-status.svg)

- Reading is the default. The popup can save a different initial status.
  Automatic progress leaves the existing status alone.
- Setting a card to **Completed** or **Dropped** stops new-chapter checks
  and hides the card from Continue reading in the popup. The app builds its widget list from up to four
  **Reading** cards. A more recent last-tracked chapter can appear before sync.

## 4. Library cards and linked sources

![Card state diagram](novel-states/4-card.svg)

- Linking is for one work read on several sites. The link is `aliasOf`.
- A linked novel follows the root card’s status for new-chapter checks.
  Continue uses the most recently read chapter across the linked records.
  If a link target disappears, the source keeps its link until it is cleared.

## 5. New chapters

![New chapters state diagram](novel-states/5-new-chapters.svg)

- **Some new** shows a count when the device can determine one. Limited feeds
  can also use comparable chapter numbers or show only “New chapter”.
- **Can't be checked** means there is no chapter source or usable work ID.
- A finished or dropped card keeps its cached result. Turning checks off for
  the whole library clears the cache. Re-enabling checks requests a fresh pass.
- A failed check keeps the last result. It is tried again after 15 minutes, then
  twice as long each time, up to a day. Otherwise a result lasts about six hours.
- If the site says the novel is gone, nothing new is shown.
- By default, each device fetches the site’s chapter list itself.
  With **Shared chapter checks** on, it asks the server first and fetches the list
  only when the server has no fresh one. See [Shared chapter discovery](chapter-catalog.md).
  The device compares each list with the bookmark and read history, then
  combines linked sources. Two devices can show different results between checks.

## 6. Sync between devices

![Sync state diagram](novel-states/6-sync.svg)

- While signed out, the browser keeps changes locally. When an account is
  linked, a matching saved checksum avoids requeuing the library. The Apple app
  opens a separate SQLite database for each account.
- The client pulls first. It only pushes pending changes. A push that returns
  canonical state and drains the batch queue can finish without another pull.
  Changes made during the request are replayed locally and can remain pending.
- The server can refuse a change, for example when a novel has too many fields. It
  isn't sent again, and Settings shows how many were refused.
- When another device already saved the same novel, the server joins the two.

## Not states

| What | Why |
| --- | --- |
| Title, notes, tags, rating, cover | Editable fields with their own validation rules. |
| **Auto** or **Manual** | Indicates whether the bookmark URL matches a registered HTTPS site. |
| `generation` | A counter raised by each restore, so a repeated restore does nothing. |

## Where the rules live

| Diagram | Code |
| --- | --- |
| 1, 2 | `src/lib/sync-core.js`, `src/lib/storage.js`, `safari-native/app-bridge.js` |
| 3 | `src/popup.js`, `src/options.js`, `src/lib/continue-reading.js` |
| 4 | `src/lib/linked-novels.js` |
| 5 | `src/lib/new-chapters.js`, `src/lib/chapter-fetch.js`, `server/chapter-worker.js` |
| 6 | `src/lib/sync-service.js`, `src/lib/sync-client.js`, `server/sync-push.js` |
