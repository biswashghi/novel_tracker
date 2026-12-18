# Library and popup performance

The biggest improvement came from deferring the Edit form. Every card used to list every other book as a possible link target. A 200-book library built 40,000 dropdown options before the reader opened a single form.

## Chromium measurements

These are medians in milliseconds across seven warm samples per build on macOS arm64 with Node 22.13 and Playwright 1.62.1. The baseline is `b4cb65a`. Each book has ten synthetic reads, no cover and no linked sources.

| Operation | 20 before | 20 after | 200 before | 200 after | Time saved at 200 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reload through layout | 95.70 | 82.10 | 362.20 | 143.20 | 60% |
| Switch sort order | 13.70 | 2.70 | 358.70 | 20.40 | 94% |
| Search for Book 1 | 6.90 | 0.30 | 237.20 | 2.00 | 99% |
| Clear search | 11.70 | 1.30 | 495.30 | 10.80 | 98% |
| Open history | 2.10 | 0.50 | 27.80 | 6.90 | 75% |
| Open Edit | 1.20 | 1.30 | 2.40 | 2.90 | -21% |
| Renderer task time across interactions | 57.25 | 15.06 | 1766.38 | 79.53 | 95% |
| Layout time across interactions | 2.81 | 1.73 | 20.38 | 10.72 | 47% |
| Popup to recent books | 70.80 | 60.50 | 129.20 | 99.90 | 23% |
| Repeat shortcut save | 18.80 | 16.40 | 167.60 | 143.60 | 14% |

The slowest of seven 200-book loads fell from 454 to 171 ms. Seven samples are too few to estimate production tail latency. The harness forces layout after each action. History includes waiting for the browser's toggle event. The renderer counters span sort through Edit, including browser work between actions. Layout time overlaps task time.

| Resource at 200 books | Before | After |
| --- | ---: | ---: |
| Elements inside the library | 64,600 | 7,200 |
| JavaScript heap in use | 25.62 MiB | 5.48 MiB |
| Chromium embedder heap in use | 116.61 MiB | 25.25 MiB |
| Full novel batches read per readable popup | 2 | 1 |
| Local extension build, uncompressed | 464,827 bytes | 465,599 bytes |

Heap figures are single Chromium snapshots after reload, entrance animations and forced garbage collection. They measure the extension page only. Browser process memory will differ. These tests exclude real sites, cold browser launch, battery use, production sync and other browsers.

## Tradeoffs

Opening Edit now builds one dropdown that scales with library size. Opening a history builds only its rows. Filtering discards cards that leave the results and recreates them if needed. Sorting moves existing cards and preserves open forms. Storage refreshes still rebuild the library. Editing by ID still reads the library from storage but converts only the selected record to display format.

## Repeat locally

Run from the repository root with Playwright Chromium installed.

```sh
npm run build:e2e
LIBRARY_BENCH=20 npm run test:e2e -- library-performance
LIBRARY_BENCH=200 npm run test:e2e -- library-performance
```

Set `NOVEL_EXTENSION_DIR` to the absolute path of a saved unpacked build to compare revisions with the same harness. Each test uses an isolated profile. The tests print raw samples and medians. The synthetic migration runs before timing. The popup uses a routed chapter and the real storage API. The shortcut test warms up with one save, then checks that each repeat returns the same book. The performance suite is opt-in to keep machine-dependent timings out of normal checks.

The next useful measurement is a real-device profile of library storage reads and rendering on iOS. On desktop, compare a synced library with an empty pending queue against this migration-heavy workload before changing storage layout.
