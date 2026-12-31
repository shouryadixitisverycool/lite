# Server performance tooling

`server/internal/perf` and `server/cmd/lite-bench` measure HTTP handler latency, verify p95 budgets in CI, generate a deterministic 3-year training dataset, and bulk-load it into Postgres for the sync and live benchmarks.

## Running locally against Postgres 18

Start Postgres 18 (or point at an existing local instance whose role has `CREATEDB`), then run `lite-bench` in embedded mode. Embedded mode starts two servers, each on its own ephemeral `lite_bench_*` database that is dropped on exit:

- The baseline server registers 5 empty accounts with 2 devices each and runs `healthz` through `auth-login`.
- The sync server loads the 3-year dataset with `SeedDataset` (about 4 s), starts one in-progress workout per user, and runs the sync and live scenarios.

Both servers are wired like `internal/app`: `sync.Service` notifies `live.Hub`, and every `/v1/*` request except `/v1/meta` sends `X-Lite-Protocol: 3`.

```bash
cd server
export LITE_TEST_DATABASE_URL="postgres://lite:lite@localhost:5432/lite?sslmode=disable"

# Run the load suite and enforce CI p95 budgets.
go run ./cmd/lite-bench --enforce-budget

# Write JSON and Markdown reports alongside stdout.
go run ./cmd/lite-bench --enforce-budget --json-out=/tmp/perf.json --markdown-out=/tmp/perf.md

# Only the 50k-set sync and live scenarios.
go run ./cmd/lite-bench --enforce-budget \
  --scenarios=sync-pull-fast,sync-pull-workout,sync-pull-first-sync,sync-push-set,sync-push-import,live-ws-fanout

# List all scenarios and budgets.
go run ./cmd/lite-bench --list
```

Run Go microbenchmarks and unit tests with:

```bash
cd server
go test -race -count=1 ./internal/perf/...
go test -run='^$' -bench=. -benchmem -benchtime=500ms ./internal/perf/...

# Query-plan assertions against the seeded dataset.
go test -count=1 -run=TestSyncQueryPlansUseIndexes -v ./internal/perf/

# Profile a sync hot path.
go test -run='^$' -bench=SyncPullFirstPageHTTP -benchtime=3s \
  -cpuprofile=/tmp/cpu.out -o /tmp/perf.test ./internal/perf/
go tool pprof -top -cum -focus=BenchmarkSync /tmp/perf.test /tmp/cpu.out
```

The Go benchmarks in the `perf` package share one seeded server, created on first use and dropped in `TestMain`.

## Running against a Raspberry Pi or VPS

Pass `--base-url` to benchmark a running `lite-server` over HTTP. Only the baseline scenarios run in this mode; the sync and live scenarios need the seeded dataset and are embedded-only. Use `--profile=target` (alias `--profile=pi`) to enforce the self-hosting budgets from [docs/sync/server.md](../../../docs/sync/server.md).

`lite-bench` measures client-observed round-trip time (including network RTT, request setup, and response draining), while [docs/sync/server.md](../../../docs/sync/server.md) states budgets inside the handler on the host box. Run `lite-bench` directly on the Pi or VPS (`--base-url=http://127.0.0.1:8080`) when checking strict `--profile=target` thresholds, or adjust budgets over a remote link with `--budget-scale` / `--budget`.

```bash
cd server

# Unauthenticated health and pool checks only.
go run ./cmd/lite-bench --base-url=http://127.0.0.1:8080 --profile=target --enforce-budget

# Include authenticated /v1/me and /v1/devices hot paths.
LITE_BENCH_TOKEN="<bearer-token>" go run ./cmd/lite-bench \
  --base-url=http://127.0.0.1:8080 \
  --profile=target \
  --enforce-budget

# Include POST /v1/login against a live server.
# The login limiter allows a burst of 10, then 1 attempt per minute per IP
# and 1 per 2 minutes per username, so back-to-back live runs can hit 429.
# Live defaults use 1 warmup + 6 samples and call POST /v1/logout on every
# created device during cleanup.
LITE_BENCH_TOKEN="<bearer-token>" \
LITE_BENCH_USERNAME="sam" \
LITE_BENCH_PASSWORD="your-password" \
go run ./cmd/lite-bench \
  --base-url=http://127.0.0.1:8080 \
  --profile=target \
  --enforce-budget
```

Adjust budgets for slower hardware or strict local runs with `--budget-scale` or repeatable `--budget scenario=duration` flags:

```bash
go run ./cmd/lite-bench --profile=target --budget-scale=1.5 --budget auth-me=12ms --enforce-budget
```

## Budgets

`target` matches the Raspberry Pi 5 budgets in [docs/sync/server.md](../../../docs/sync/server.md). `ci` adds headroom for scheduling jitter on shared GitHub Actions runners while still failing on missing indexes, N+1 queries, or lock regressions. Any non-zero error rate fails the gate. The Markdown report shows both columns: `Budget (p95)` is the enforced profile, `Pi target (p95)` is the Pi budget.

### Baseline scenarios

| Scenario | Endpoint | Target p95 | CI p95 | What it checks |
|---|---|---:|---:|---|
| `healthz` | `GET /healthz` | 3 ms | 10 ms | HTTP routing and JSON encoding |
| `meta` | `GET /v1/meta` | 3 ms | 10 ms | Version metadata JSON response |
| `readyz` | `GET /readyz` | 5 ms | 15 ms | Postgres pool ping round-trip |
| `auth-me` | `GET /v1/me` | 10 ms | 20 ms | Bearer SHA-256 + `devices` + `users` lookup |
| `auth-devices` | `GET /v1/devices` | 10 ms | 20 ms | Bearer auth + `devices` list query |
| `auth-login` | `POST /v1/login` | 450 ms | 800 ms | Argon2id (19 MiB, t=2, semaphore=2) under concurrency 4 |

### Sync and live scenarios (50k-set dataset)

| Scenario | What one request does | Pi target p95 | CI p95 | Exempt from 50 ms |
|---|---|---:|---:|---|
| `sync-pull-fast` | `GET /v1/sync/pull` with a cursor at every owner's tip | 5 ms | 15 ms | No |
| `sync-pull-workout` | `GET /v1/sync/pull` with one friend one rev behind; returns their in-progress workout (3 database round trips) | 15 ms | 35 ms | No |
| `sync-pull-first-sync` | `GET /v1/sync/pull?limit=1000` with no cursor, from a second device | 150 ms | 300 ms | Yes |
| `sync-push-set` | `POST /v1/sync/push` of 1 to 10 completed sets into the user's live workout | 15 ms | 35 ms | No |
| `sync-push-import` | `POST /v1/sync/push` of 200 new workout, entry and set ops (`source: hevy`) | 150 ms | 300 ms | Yes |
| `live-ws-fanout` | Push one set, then wait until a friend's open `/v1/live` socket receives `{"t":"changed"}` for the pusher | 15 ms | 35 ms | No |

Details that matter when reading the numbers:

- Sync scenarios run at `--sync-concurrency` (default 4). Push workers act as user `worker mod 5`, so at 5 workers or fewer each worker is one phone and pushes never wait on another worker's per-user lock. Above 5, two workers share a user and push p95 includes that lock wait.
- `sync-pull-workout` starts a fresh in-progress workout per user in `Prepare`, so sets piled up by earlier push scenarios don't change what it measures.
- `sync-push-set` and `sync-push-import` build their payloads inside the timed request, as a phone would. For an import batch that is about 0.5 ms of a ~40 ms request.
- `sync-pull-first-sync` and `sync-push-import` use `--heavy-samples` (60) and `--heavy-warmup` (5).
- `live-ws-fanout` runs at concurrency 1 so each nudge maps to one push. The embedded hub's coalescing window is 1 ms instead of 1 s. Production holds back repeat nudges for the same owner for a second on purpose. That is a fixed delay, not latency, and with five pushers it would swamp every sample after the first.
- Each scenario's `Prepare` builds its cursors from `sync_state` and checks them with a real pull: the fast-path cursor must return nothing, and the one-workout cursor exactly one workout.

### Measured numbers

Embedded mode on an 8-core arm64 dev box (Postgres 18.7 in Docker, `synchronous_commit = on`), CI profile, median of 3 `lite-bench` runs:

| Scenario | p50 | p95 | p99 | Pi target p95 |
|---|---:|---:|---:|---:|
| `sync-pull-fast` | 1.91 ms | 2.26 ms | 3.63 ms | 5 ms |
| `sync-pull-workout` | 3.23 ms | 5.41 ms | 6.73 ms | 15 ms |
| `sync-pull-first-sync` | 17.10 ms | 32.28 ms | 35.50 ms | 150 ms |
| `sync-push-set` | 4.82 ms | 7.76 ms | 11.76 ms | 15 ms |
| `sync-push-import` | 37.97 ms | 55.93 ms | 63.89 ms | 150 ms |
| `live-ws-fanout` | 3.74 ms | 5.38 ms | 9.22 ms | 15 ms |

These are client round trips, so they include HTTP and the bearer-token lookup on top of the handler time the docs budget. The fast-path p95 is the one closest to its Pi target: single runs on this box ranged from 2.3 ms to 5.1 ms, depending on what else the machine was doing. Its floor is four database round trips (auth, `BEGIN`, the batch, `COMMIT`), not Go code.

### Optimizations and their effect

Profiling the benchmarks above turned up three costs in Go code. Status codes, headers and the decoded JSON are unchanged. The gzip change alters the compressed bytes, not what they decode to.

1. **UUIDs went through text.** `uuid.UUID` implements `sql.Scanner` and `driver.Valuer`, and pgx prefers both over its binary path. Every scanned uuid was hex-encoded and parsed back, and every uuid parameter was formatted as a string, rejected by the binary encoder (which built an error with `fmt.Sprintf`) and parsed again. `internal/db/uuid.go` registers a codec that copies the 16 bytes both ways, for `uuid` and `uuid[]`.
2. **`Timestamp.MarshalJSON` ran `json.Marshal` on a string.** It now appends the quoted RFC 3339 string straight into a 26-byte buffer. A first-sync page has about 2,000 timestamps.
3. **gzip ran at level 6.** On a 258 KB first-sync page, level 1 takes 1.24 ms instead of 2.93 ms and produces 49 KB instead of 44 KB. The pooled writers now use `gzip.BestSpeed`.

Push also now sends its `sync_state` lock in the same pipelined batch as the state loads, which saves one round trip per push. Postgres runs pipelined statements in order, so the loads still run with the lock held.

`benchstat` over 6 runs of each `testing.B` benchmark (calls `sync.Service` directly, plus JSON encoding; the `HTTP` variant adds auth, middleware and gzip). `~` means no significant change:

| Benchmark | time/op before | after | delta | allocs/op before | after | delta |
|---|---:|---:|---:|---:|---:|---:|
| `SyncPullFast` | 1.08 ms | 1.06 ms | ~ | 292 | 192 | -34% |
| `SyncPullWorkout` | 2.19 ms | 2.16 ms | ~ | 786 | 472 | -40% |
| `SyncPullFirstPage` | 15.6 ms | 11.6 ms | -26% | 45.7k | 21.2k | -54% |
| `SyncPullFirstPageHTTP` | 19.8 ms | 14.4 ms | -27% | 45.9k | 21.3k | -54% |
| `SyncPushSet` | 3.71 ms | 3.34 ms | -10% | 868 | 405 | -53% |
| `LiveFanout` | 216 µs | 226 µs | ~ | 111 | 111 | ~ |

`lite-bench` p95, median of 3 runs before and after:

| Scenario | p95 before | p95 after |
|---|---:|---:|
| `sync-pull-fast` | 2.62 ms | 2.26 ms |
| `sync-pull-workout` | 4.45 ms | 5.41 ms |
| `sync-pull-first-sync` | 44.92 ms | 32.28 ms |
| `sync-push-set` | 9.46 ms | 7.76 ms |
| `sync-push-import` | 58.61 ms | 55.93 ms |
| `live-ws-fanout` | 5.72 ms | 5.38 ms |

The pull-fast and pull-workout handlers wait on Postgres and barely moved. Their tail varies more between runs than the change, as the `sync-pull-workout` row shows. The gains are in first sync and push, where Go was doing real work per row.

### Query plans

`TestSyncQueryPlansUseIndexes` attaches a pgx tracer to a second pool and records every statement that real pulls (fast path, one workout, first page) and pushes send. The pushes cover inserts, updates, cascading deletes, a reaction, rejections that load `current`, and the `applied_ops` purge. It keeps up to 3 distinct argument lists per statement, because the same pull query runs with a narrow bound (`rev > tip-1`) and a wide one (`rev > 0` on first sync). That gives 127 argument lists over 72 distinct statements. Each runs under `EXPLAIN (ANALYZE, FORMAT JSON)` inside a rolled-back transaction and is checked two ways:

- With normal planner settings, no `Seq Scan` on `workouts`, `exercise_entries`, `sets`, `reactions`, `applied_ops` or `body_weights` (each has over 1,000 rows after `ANALYZE`).
- With `enable_seqscan = off`, no `Seq Scan` on those tables or on `custom_exercises`, `routines`, `routine_folders`, `exercise_notes`, `exercise_settings` and `inbox_marks`. Postgres only falls back to a Seq Scan there when no index can serve the query. Those six tables hold 25 rows or fewer, where a Seq Scan is the planner's correct choice, so they only get this pass.

Each statement is also planned with `EXPLAIN (GENERIC_PLAN)` and checked like the first pass. pgx caches prepared statements, and after five runs Postgres may switch one to its generic plan, which doesn't see the parameter values.

The rows the test deletes are ones it created, so `-count=2` works on the shared database. Dropping `sets_workout` makes 4 statements fail, 14 checks across the three passes. No new indexes were needed.

## Synthetic 3-year dataset

`perf.GenerateDataset(perf.DefaultDatasetConfig())` builds a deterministic dataset for 5 friends over 3 years:

- 5 users (`sam`, `ria`, `kai`, `maya`, `dev`) with mutual friendships (20 directed rows)
- ~3,005 workouts (600 historical + 1 active in-progress workout per user, ~15% `hevy` source, ~2% tombstones)
- ~15,000 exercise entries and ~50,000 sets across all 7 exercise kinds, with progressive overload PR flags (`weight`, `reps`, `volume`, `oneRm`, `duration`, `distance`)
- Custom exercises (including archived ones), routines, routine folders, body weight logs, and friend reactions with spec UUIDv5 IDs

Use the struct slices directly for bulk `COPY` / batch inserts into Postgres, or build `POST /v1/sync/push` JSON batches (`<= 200` ops and `<= 256 KiB` per batch, parents before children, pushing every user's entities before any reactions) with `ds.EntityPushOpsForUser`, `ds.ReactionPushOpsForUser`, and `perf.BuildPushBatches`.

## Bulk seeding

`perf.SeedDataset(ctx, pool, ds, perf.SeedOptions{PasswordHash: hash})` writes the dataset with `pgx.CopyFrom` in one transaction, then runs `ANALYZE`. It fills `users`, `devices` (fresh bearer tokens), `profiles`, `sync_state`, `friendships`, `workouts`, `exercise_entries`, `sets`, `custom_exercises`, `routines`, `routine_folders`, `body_weights`, `reactions` and `applied_ops`. Revs come from the dataset, and `server_meta.epoch` is set to `ds.ServerEpoch`. `applied_ops` gets one row per op from the last 90 days before the reference time, two for completed sets (create, then complete), which is what the 90-day purge leaves behind: about 10,000 rows.

The default dataset loads these rows:

| Table | Rows |
|---|---:|
| `sets` | 51,177 |
| `exercise_entries` | 15,655 |
| `applied_ops` | 10,286 |
| `workouts` | 3,010 |
| `reactions` | 2,052 |
| `body_weights` | 1,560 |
| `custom_exercises`, `routines`, `routine_folders` | 25, 25, 15 |

The embedded server gets a real argon2id hash by registering one throwaway account and deleting it, so `POST /v1/login` works for every seeded user.
