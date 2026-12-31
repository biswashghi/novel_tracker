# Structural review for 1.8.2

The review followed a save from the popup to the library queue, the background sync request, token refresh and the account controls. It also checked the options page, new chapter preferences and background jobs. It did not audit every parser or native view.

| Finding | Consequence | Change |
| --- | --- | --- |
| The popup success timeout could still run during a second save. | It could replace the progress label and enable the button while the request was pending. | Each button transition cancels the previous timeout and clears transient styling. |
| Authentication repeated identity fields during refresh and activation. | A refresh could accidentally change the session revision or pending account. | The session policy separates remembering current credentials from activating a different session. |
| Token lifetime, skew and renewal used embedded numbers with different units. | Changing one margin could produce a late or repeated refresh. | Both issuers share deadline calculations, including zero-lifetime and boundary tests. |
| Sync persistence and account display interpreted state independently. | A stale timestamp or error could hide the current state. | A single status module defines stored values and the display precedence for account review, signed-out, busy, failed and saved states. |
| Theme handling surrounded notification, reading and catalog controls in the library controller. | A second enabled flag could disagree with saved preferences. | Appearance owns the theme control. Reading preferences render from one settings object and the library consumes the same enabled value. |
| Alarm registration and dispatch were separate lists. | A job could be scheduled without a corresponding handler. | A single task map binds frequency to behavior. Startup reuses the periodic sync routine. |
| A long note preview used a raw string slice. | A cutoff could split an emoji. | The preview uses the existing safe text limiter. Cover initials take the first code point of each word. |

## Authentication boundaries

The ordinary account remains authoritative for sign-in, catalog, sign-out, account deletion and rollback. The optional sync session is local to the account revision, subject and provider. Only the background sync pass can adopt it. It is never part of a library export or message response.

Without the server offer, a successful sync creates no exchange requests. Only Chrome can accept an offer. The server must restrict offers and write authorization separately to approved identities. The client verifies a challenge-bound grant, token rotation and an unchanged server library and cursor before saving the credential. Failed requests leave the previous sign-in intact. No app, device, library or account identifiers were added to the API usage ledger.

## Remaining work

The options page still coordinates card rendering, library queries and editor lifetime. A later extraction should preserve open drafts and focused fields across storage events. Safari's app and web extension also share a keychain record. Its issuer change needs coordination across both clients before enabling that platform.
