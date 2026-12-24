# Novel states

Every state a novel can be in, and what moves it from one to the next. Read the
overview first. Diagrams 2 to 6 zoom in on **In the library**, where a novel is in
one state from each of them at the same time.

How to read them: a blue box is a state, and the yellow label on an arrow is what
happened to move the novel along it. Text in `[brackets]` must also be true. An
arrow to or from a grey group applies to every state inside.

## 1. Overview: from saved to removed

![Overview state diagram](novel-states/1-overview.svg)

- **Waiting to be added:** see [Share menu](platform-architecture.md#share-menu).
  A chapter of a novel already in the library is added to that novel instead. If
  the novel was deleted after the chapter was shared, the chapter is dropped.
- **Deleted:** the novel keeps its details, and changes to it are ignored. A
  restored novel comes back as it was. Saving a deleted novel again makes a new one.
- **Late changes:** a change made offline before the delete, but sent after the
  novel was restored, still applies. The newer edit of each field wins.

## 2. Place: how far you have read

![Place state diagram](novel-states/2-place.svg)

- The bookmark is the most recent read, even when it is an earlier chapter.
- On a supported site, opening a chapter counts as reading it. With **Count a
  chapter once I've read most of it** on, it counts at 85% of the page, or after
  15 seconds on a page too short to scroll. Elsewhere the reader saves each chapter.
- Reads beyond the latest 500 that are over 400 days old are kept only as a count.

## 3. Status: what you have set it to

![Status state diagram](novel-states/3-status.svg)

- Only the reader changes the status. Reading a chapter doesn't.
- **Finished with** stops new-chapter checks and hides the novel from the popup's
  Continue reading. The widgets list only **Reading**.

## 4. Card: how the library shows it

![Card state diagram](novel-states/4-card.svg)

- Linking is for one work read on several sites. The link is `aliasOf`.
- A linked novel follows the main novel's status for new-chapter checks.

## 5. New chapters: anything out that you have not read

![New chapters state diagram](novel-states/5-new-chapters.svg)

- **Some new** shows a number, or just "New chapter" when the site's list doesn't
  reach back to the bookmark.
- **Can't be checked** changes only when a later version adds the site.
- When checks start again, the last result shows until the next check.
- A failed check keeps the last result. It is tried again after 15 minutes, then
  twice as long each time, up to a day. Otherwise a result lasts about six hours.
- If the site says the novel is gone, nothing new is shown.
- **Who does the checking:** each device fetches the site's chapter list itself.
  With **Shared chapter checks** on, it asks the server first and fetches the list
  only when the server has no fresh one. See [Shared chapter discovery](chapter-catalog.md).
  Either way the device compares the list with the bookmark, so this state is never
  synced and two devices can differ for a while.

## 6. Sync: whether your other devices can see the latest change

![Sync state diagram](novel-states/6-sync.svg)

- Signed out, changes stay waiting on the device. Signing in to a different account
  makes the whole library waiting again.
- The server can refuse a change, for example when a novel has too many fields. It
  isn't sent again, and Settings shows how many were refused.
- When another device already saved the same novel, the server joins the two.

## Not states

| What | Why |
| --- | --- |
| Title, notes, tags, rating, cover | Details. Any value is allowed at any time. |
| **Auto** or **Manual** | Describes the bookmark's site: whether Novel Tracker supports it. |
| `generation` | A counter raised by each restore, so a repeated restore does nothing. |

## Where the rules live

| Diagram | Code |
| --- | --- |
| 1, 2 | `src/lib/sync-core.js`, `src/lib/storage.js`, `safari-native/app-bridge.js` |
| 3 | `src/popup.js`, `src/options.js`, `src/lib/continue-reading.js` |
| 4 | `src/lib/linked-novels.js` |
| 5 | `src/lib/new-chapters.js`, `src/lib/chapter-fetch.js`, `server/chapter-worker.js` |
| 6 | `src/lib/sync-service.js`, `src/lib/sync-client.js`, `server/sync-push.js` |
