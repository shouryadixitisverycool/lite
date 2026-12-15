# Server performance tooling

`server/internal/perf` and `server/cmd/lite-bench` measure HTTP handler latency, verify p95 budgets in CI, and generate a deterministic 3-year training dataset for sync load tests.

## Running locally against Postgres 18

Start Postgres 18 (or point at an existing local instance whose role has `CREATEDB`), then run `lite-bench` in embedded mode. Embedded mode creates an ephemeral `lite_bench_*` database, applies migrations, starts `httpapi` on `127.0.0.1:0`, seeds 5 users with 2 devices each, runs every scenario, and drops the database on exit.

```bash
cd server
export LITE_TEST_DATABASE_URL="postgres://lite:lite@localhost:5432/lite?sslmode=disable"

# Run the load suite and enforce CI p95 budgets.
go run ./cmd/lite-bench --enforce-budget

# Write JSON and Markdown reports alongside stdout.
go run ./cmd/lite-bench --enforce-budget --json-out=/tmp/perf.json --markdown-out=/tmp/perf.md

# List all active scenarios and defined sync budgets.
go run ./cmd/lite-bench --list
```

Run Go microbenchmarks and unit tests with:

```bash
cd server
go test -race -count=1 ./internal/perf/...
go test -run='^$' -bench=. -benchmem -benchtime=500ms ./internal/perf/...
```

## Running against a Raspberry Pi or VPS

Pass `--base-url` to benchmark a running `lite-server` over HTTP. Use `--profile=target` (alias `--profile=pi`) to enforce the self-hosting budgets from [docs/sync/server.md](../../../docs/sync/server.md).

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

`target` matches the Raspberry Pi 5 budgets in [docs/sync/server.md](../../../docs/sync/server.md). `ci` adds headroom for scheduling jitter on shared GitHub Actions runners while still failing on missing indexes, N+1 queries, or lock regressions. Any non-zero error rate fails the gate.

### Active scenarios today

| Scenario | Endpoint | Target p95 | CI p95 | What it checks |
|---|---|---:|---:|---|
| `healthz` | `GET /healthz` | 3 ms | 10 ms | HTTP routing and JSON encoding |
| `meta` | `GET /v1/meta` | 3 ms | 10 ms | Version metadata JSON response |
| `readyz` | `GET /readyz` | 5 ms | 15 ms | Postgres pool ping round-trip |
| `auth-me` | `GET /v1/me` | 10 ms | 20 ms | Bearer SHA-256 + `devices` + `users` lookup |
| `auth-devices` | `GET /v1/devices` | 10 ms | 20 ms | Bearer auth + `devices` list query |
| `auth-login` | `POST /v1/login` | 450 ms | 800 ms | Argon2id (19 MiB, t=2, semaphore=2) under concurrency 4 |

### Defined sync budgets

These budgets are registered in `perf.DefaultBudgets` today and match [docs/sync/server.md](../../../docs/sync/server.md):

| Scenario | Endpoint | Target p95 | CI p95 | Exempt from 50 ms target |
|---|---|---:|---:|---|
| `sync-pull-fast` | `GET /v1/sync/pull` (no changes) | 5 ms | 15 ms | No |
| `sync-pull-workout` | `GET /v1/sync/pull` (1 friend workout, 3 round trips) | 15 ms | 35 ms | No |
| `sync-push-set` | `POST /v1/sync/push` (1 to 10 ops) | 15 ms | 35 ms | No |
| `sync-push-import` | `POST /v1/sync/push` (200 ops) | 150 ms | 300 ms | Yes |
| `sync-pull-first` | `GET /v1/sync/pull` (1,000 to 2,000 rows) | 150 ms | 300 ms | Yes |

## Synthetic 3-year dataset

`perf.GenerateDataset(perf.DefaultDatasetConfig())` builds a deterministic dataset for 5 friends over 3 years:

- 5 users (`sam`, `ria`, `kai`, `maya`, `dev`) with mutual friendships (20 directed rows)
- ~3,005 workouts (600 historical + 1 active in-progress workout per user, ~15% `hevy` source, ~2% tombstones)
- ~15,000 exercise entries and ~50,000 sets across all 7 exercise kinds, with progressive overload PR flags (`weight`, `reps`, `volume`, `oneRm`, `duration`, `distance`)
- Custom exercises (including archived ones), routines, routine folders, body weight logs, and friend reactions with spec UUIDv5 IDs

Use the struct slices directly for bulk `COPY` / batch inserts into Postgres, or export ordered `POST /v1/sync/push` JSON batches (`<= 200` ops and `<= 256 KiB` per batch, parents before children, all non-reaction entities before cross-user reactions):

```go
ds := perf.GenerateDataset(perf.DefaultDatasetConfig())
batches, err := ds.ReplayPushBatches()
```

## Wiring sync scenarios once `/v1/sync/*` lands

Once the sync migrations and handlers merge into `main`, add the sync scenarios in three steps without touching the stats or report engine:

1. **Seed the 3-year dataset in `EmbeddedServer`.** Bulk-insert `ds.Users` (using matching `users.id` / `profiles.user_id` rows plus `sync_state`), `ds.Friendships`, `ds.CustomExercises`, `ds.RoutineFolders`, `ds.Routines`, `ds.BodyWeights`, `ds.Workouts`, `ds.ExerciseEntries`, `ds.Sets`, and `ds.Reactions` into `es.Pool`. If replaying over HTTP instead of SQL seeding, create matching user accounts and friendships first, then send `ds.ReplayPushBatches()` in order so every user's workouts exist before any friend reactions run.
2. **Implement each sync scenario as a `perf.Scenario` (or `perf.FuncScenario`):**
   - `sync-pull-fast`: fetch the current cursor once in `Prepare`, then call `GET /v1/sync/pull?cursor=<tip>` in `RunOne`.
   - `sync-pull-workout`: push one set to a friend's in-progress workout with `ds.BuildSetLogBatch(...)` (for direct SQL-seeded runs, rolling a friend's cursor back by 1 rev from their tip also hits their in-progress workout; HTTP-replayed runs assign later revisions to reactions so push a fresh set instead), then call `GET /v1/sync/pull?cursor=<prev>` in `RunOne`.
   - `sync-push-set`: call `ds.BuildSetLogBatch(userID, workoutID, entryID, 3, uint64(seq))` and `POST /v1/sync/push` with `X-Lite-Protocol: 1`.
   - `sync-push-import`: send prebuilt 200-op `EncodedPushBatch` payloads from `ds.EntityPushOpsForUser(...)` (with fresh `opId`s per iteration) to `POST /v1/sync/push`.
   - `sync-pull-first`: call `GET /v1/sync/pull?limit=1000` with no cursor.
3. **Register the scenario names** in `perf.ScenarioNames` and `cmd/lite-bench/main.go`. Their budgets are already in `perf.DefaultBudgets`.
