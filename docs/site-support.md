# Reading site feature matrix

[Latest GitHub checks](https://github.com/biswashghi/novel_tracker/actions/workflows/live-site-check.yml) · [Adding a site](../src/sites/README.md)

Once you save a chapter, **Reader** covers automatic progress and
chapter history on recognized pages. **Live** means the parser recognized
a public chapter in Chromium. **Fixture** means the packaged extension passed
a local simulation but the public reader blocked the automated check.
These checks cover selected pages. They cannot guarantee every book, login
state, region or future site layout.

**Updates** powers the new-chapter badge and optional notifications.
A dash means that we have no reliable public list for that site. A recent
list can signal updates without an exact count when it omits the bookmark.
Shared checks also require the API deployment and catalog opt-in.

The cover columns show where we found image URLs on public samples. The
library tries the book page when the saved cover is missing or broken and
**Find missing covers** is enabled. **?** means a lookup exists but access
was blocked. **—** means no cover was found or no lookup exists. Hosts can
still block image loading. Readers can set a cover URL manually.

## Additional reading sites

| Site | Reader | Updates | Chapter cover | Book page cover | Limits |
|---|---|---|---|---|---|
| FreeWebNovel.net | Live | Recent | Yes | Yes | Only the latest section is checked. The archive runs in the opposite order. |
| FreeWebNovel.com | Live | — | Yes | ? | Public index challenged direct requests. |
| Novel Phoenix | Live | — | Yes | Yes | No verified ordered public feed. |
| Vanish Into Fiction | Fixture | — | ? | ? | Access challenge. Only numbered chapter routes under a series are recognized. |
| Fringe Capybara | Live | — | — | — | Contents slugs differ from chapter slugs. Some links repeat. |
| Vanilla Muse Novels | Live | — | — | — | Numbered posts on VMNovels only. External translations open on other sites. |
| BornToBeNovel | Live | — | Yes | Yes | Reader content loads asynchronously. The index includes premium links. |
| Fenrir Realm | Live | — | — | Yes | A verification screen may replace the chapter. Wait for readable text. |
| Peaches at Dusk | Live | Recent | Yes | Yes | Index and cover requests are limited to APV and RWP. The index is paginated. |
| Jadefish Translation | Fixture | Public links | — | Yes | The chapter advertises a site icon. The title can fall back to a series abbreviation. |
| WTR-LAB | Live | — | — | Yes | Only the active chapter in the continuous reader is tracked. |
| Chrysanthemum Garden | Live | Public links | Yes | Yes | Only links marked as having text count. Empty listings are ignored. |
| Boti Translation | Live | — | — | — | A chapter needs a same-site book link to identify its series. |
| Empire Novel | Fixture | — | ? | ? | Access challenge. Only numeric chapter routes under a novel are recognized. |
| NovelFull | Live | Recent | Yes | Yes | Checks the six latest chapters on novelfull.net. Automated requests can encounter a verification screen. |
| Spiracle.dev | Manual | — | — | — | Redirected to an audiobook catalog. No verified chapter reader or audio position tracking. |

The nightly **Reader scope and background policies** table covers all registered
sites, including existing ones. It reports chapter boundaries, chapter cover
hits, independent book page lookups and public source checks. An unavailable
sample stays unverified. A successful lookup means the parser found an image
URL. The check does not download artwork or identify readers.
