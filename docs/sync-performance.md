# Sync performance checks

Run `make sync-benchmark` with Docker Compose, Linux cgroup v2 containers and
ports 18792 and 18793 available. This opt-in test creates a disposable local
project with the test realm and PostgreSQL statement statistics. It changes the
log floor and ages a synthetic deletion, then removes its own volumes on exit.
Do not point it at a shared stack. It is separate from PR checks.

To compare an already built pre-optimization image, run
`EXPECT_NOOP_UPDATES=3 make sync-benchmark BENCHMARK_IMAGE=novel-tracker-api:perf-before`.
That mode expects one state rewrite per retry or invalid batch and skips the
new purge regression check. Use identical hardware and keep other load low.

The library grows from 20 to 200 to 1,000 books. The latter two cases include
1,000 history events. Each row measures three operations, with nearest-rank
p50 and p95 in milliseconds. With three samples p95 is the maximum, so use
these as smoke measurements. Repeat on a quiet host for capacity decisions.
The idle row measures one authenticated pull. The client tests separately
check request counts, pagination and a save arriving while a pull is in flight.

- Counts, response body bytes, SQL calls, sync state updates, statement WAL
  bytes and API container CPU milliseconds are totals for each row.
- SQL counters include instrumentation and background activity. Lock time
  measures execution of the advisory lock statement including any wait.
- Peak MiB is the API container high-water mark since startup. It includes
  seeding. The concurrent case times both requests together and the stale
  cursor case includes every snapshot page.

## Upload profiling on December 28, 2026

The second table from `make sync-benchmark` reads the isolated API logs
after timing finishes. It reports per-request medians, including each member
of a concurrent pair. A dash means a stage did not run. Old images without
profiling still support the original benchmark table.

The following local Docker results use synthetic data and three trials per
case. Times are milliseconds. Bytes refer to HTTP bodies before any proxy
compression. The total includes client overhead. Individual stage medians
need not sum to the median total.

| Books | Edits | Sent bytes | Returned bytes | Total | Read state | Decode | Merge | Encode state | Write state | Encode reply |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 1 | 246 | 8,345 | 4.1 | 0.31 | 0.05 | 0.03 | 0.03 | 0.26 | 0.04 |
| 200 | 1 | 250 | 328,259 | 15.6 | 2.04 | 1.03 | 0.04 | 0.64 | 4.27 | 0.70 |
| 1,000 | 1 | 250 | 690,257 | 28.6 | 3.97 | 2.17 | 0.07 | 1.39 | 9.88 | 1.38 |
| 1,000 | 500 | 119,235 | 778,939 | 46.6 | 4.32 | 2.29 | 2.63 | 1.43 | 10.01 | 1.62 |

For a single edit, reading and rewriting the library dominated the merge.
At 1,000 books retry and invalid batches performed zero state updates.
Three concurrent pairs accumulated 65.92 ms in advisory lock statements
across six uploads. Compare concurrent and single requests separately.

In the API logs `receiveAndParseMs` includes body transfer and JSON parsing.
`preHandlerMs` includes authentication. `poolMs` measures connection checkout,
`advisoryLockMs` includes the lock round trip, and `stateReadMs` includes the
deletion guard and row lock. `lookupMs` covers receipts and mappings, while
`logWriteMs` covers writing mappings, receipts and the mutation log. State
serialization and response serialization are separate. Failed requests can
have partial timings. The v1 response still returns canonical state on changes.
Any smaller response contract would need a compatible rollout.

## Local Docker comparison on December 12, 2026

Baseline was commit `a413444`. These are observed medians in milliseconds.
Other local containers were running during testing.

| Books | Changes | Baseline | Updated |
| ---: | ---: | ---: | ---: |
| 20 | 1 | 7.3 | 3.8 |
| 20 | 100 | 85.5 | 48.3 |
| 20 | 500 | 412.8 | 216.4 |
| 200 | 1 | 28.5 | 19.5 |
| 200 | 100 | 243.8 | 69.4 |
| 200 | 500 | 1331.0 | 430.5 |
| 1,000 | 1 | 40.9 | 27.9 |
| 1,000 | 100 | 407.6 | 70.2 |
| 1,000 | 500 | 2098.0 | 238.9 |

For the three largest pushes, API CPU time fell from 5,795 to 344 ms.
Response size stayed at 2,336,814 bytes total. For three duplicate retries,
state updates fell from three to zero and measured WAL from 219,725 to
1,127 bytes. Retry median rose from 84 to 94 ms in this run. The remaining
3,016 SQL calls include per-item receipt and mapping queries. Recheck with
more samples before changing those lookups. The stale snapshot median also
varied from 38 to 43 ms. Single-page idle cycles now use one GET instead of
two. The server still validates and applies mutations in request order.

## Readiness and log rotation

The shared Compose configuration probes the API every five seconds during startup, then
every 30 seconds with four retries and a five-second timeout. This schedules
about 2,880 probes per day instead of 17,280. Slow failures add timeout time.
The production deploy script polls readiness independently. Docker rotates
each service's JSON logs at 10 MiB with up to three files per container.

After rollout, compare matched 24-hour windows
including cleanup and backup. Record probe counts, CPU, peak memory, log
growth, time to detect and recover from a database outage, and whether
retained logs cover incidents. Reverting the shared probe and logging settings and
recreating the containers restores the previous behavior. Keep production
rollout gated on a fresh database backup and isolated restore.

In the local outage trial the first API probe succeeded after five seconds.
Stopping PostgreSQL dropped an idle pool connection. The API stayed running,
returned 503 and Docker marked it unhealthy after 141 seconds. After database
restart, readiness returned 200 with schema 0003 and Docker reported healthy
after 30 seconds with no API restart. Keycloak exited during the simulated
outage while it was still starting. This trial verifies API recovery only.
