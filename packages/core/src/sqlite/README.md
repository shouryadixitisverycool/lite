# SQLite store

`SqliteSyncStore` is the `SyncStore` the app ships with. It runs the same `SyncEngine` scenarios as `MemorySyncStore` (see `sync/engine.suite.ts`) against real SQLite files, and it has a `getFriendsOverview()` query for the friends screen.

Nothing in this folder imports Node, React or Expo. The store talks to SQLite through `SqlDatabase` in `driver.ts`, which has four methods: `exec`, `run`, `get` and `all`. The store sends BEGIN, COMMIT and ROLLBACK itself and runs one transaction at a time, so an adapter has nothing else to do.

## Using it in the app

```ts
import * as SQLite from "expo-sqlite";
import { type SqlDatabase, type SqlParams, type SqlRow, SqliteSyncStore } from "@lite/core";

export async function openStore(): Promise<SqliteSyncStore> {
  const db = await SQLite.openDatabaseAsync("lite.db");
  const driver: SqlDatabase = {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      const r = await db.runAsync(sql, [...params]);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    get: <T extends SqlRow>(sql: string, params: SqlParams = []) =>
      db.getFirstAsync<T>(sql, [...params]),
    all: <T extends SqlRow>(sql: string, params: SqlParams = []) =>
      db.getAllAsync<T>(sql, [...params]),
  };
  return SqliteSyncStore.open(driver); // runs migrations
}
```

Rules for the connection:

- Give the store its own connection and do every write through `store.transaction()`. The unfriend prune finds rows through a `known_owners` table that only the store's upserts fill in. Rows written behind the store's back can survive an unfriend.
- Run any extra screen query through `store.read(async (db) => ...)`. It waits for the running transaction to finish, so it never sees half a write.
- Don't call `withTransactionAsync` on the same connection. The store already wraps each transaction.
- Don't call `read()`, `getFriendsOverview()`, `checkpointNow()`, `onBackground()` or `transaction()` inside a `transaction()` or `read()` callback. They share one queue, so the inner call waits for the outer one, which waits for it, and neither finishes. Refresh the screen after the save resolves. Inside `read()`, use `readFriendsOverview(db, options)`.

In Node, wrap `node:sqlite` with `createNodeSqliteDriver(new DatabaseSync(path))`.

## WAL checkpointing

SQLite's default `wal_autocheckpoint = 1000` checkpoints inside whichever `COMMIT` crosses 1,000 WAL pages. During a large import or pull, that commit is often a live set tap, stalling it for 35 to 60 ms.

`SqliteSyncStore.open()` disables `wal_autocheckpoint`, sets `PRAGMA journal_size_limit` to 4 MiB, and runs checkpoints through `SqlDatabase` (`PRAGMA wal_checkpoint(...)`) on the store's own queue, between transactions, never inside one. This works unchanged on `expo-sqlite` and `node:sqlite`.

- **Idle checkpoints.** After 1,000 ms with no write transaction, the store runs `PRAGMA wal_checkpoint(PASSIVE)` on the store queue. Read traffic does not reset the write-idle clock, though a queued read or write still makes an idle checkpoint yield and try again later. `PASSIVE` never waits on readers or writers, and after a complete pass the next commit resets the WAL and shrinks the `-wal` file back to `journal_size_limit`. If an earlier safety-cap pass temporarily lifted `journal_size_limit`, the next idle pass runs a non-blocking `TRUNCATE` to drop `-wal` to 0 bytes and restores the limit once `TRUNCATE` succeeds.
- **Safety cap and incremental WAL flushes.** If the store is never idle (for instance during a multi-second import), two mechanisms bound both the WAL file and worst-case tap latency without touching normal single-set saves:
  1. Every 1,024 estimated unsynced pages (about 4 MiB, `walSyncPages`), a short background flush runs a zero-diff `PRAGMA user_version` commit under temporary `synchronous = FULL` and `busy_timeout = 0` after a 5 ms yield (`BG_YIELD_MS`), with a `2 * walSyncPages` fallback for tight microtask loops. Flushing `-wal` in small steps between transactions keeps the later cap checkpoint from paying one 60+ ms `fsync` of 50+ MiB of dirty WAL. Normal gym logging never hits this threshold because idle checkpoints reset the counter after each set.
  2. Once estimated growth crosses 16,384 pages (about 64 MiB, `capPages`), the scheduler waits the same 5 ms yield so already-due UI taps go first (enqueuing directly after 4 deferred commits so tight microtask loops cannot starve it), then runs `PRAGMA wal_checkpoint(PASSIVE)` on the store queue with `PRAGMA journal_size_limit = -1`. Skipping inline truncation keeps the next live tap from stalling on `ftruncate`, while `PASSIVE` lets subsequent commits reuse the WAL file from frame 1 so it stays bounded even if writes never stop. Once writes pause for `idleMs` or `onBackground()` runs, the store runs non-blocking `TRUNCATE` (with `busy_timeout = 0` so an external read snapshot returns `busy: true` right away instead of stalling for 5 seconds) and restores `journal_size_limit` once `TRUNCATE` succeeds. While an external reader holds a snapshot, the store keeps `journal_size_limit` lifted, delays the next cap retry by another `capPages`, and retries on the idle timer with backoff.
- **Crash recovery.** Committed transactions survive an app crash or kill in the WAL even before any checkpoint runs (under `synchronous = NORMAL`, a power cut or OS crash can still drop commits since the last WAL sync or checkpoint). On `open()`, the store runs one non-blocking `PASSIVE` checkpoint so any WAL left behind by a killed process drains immediately; if another connection holds a read snapshot during `open()`, the scheduler seeds its pending-page count from the WAL and retries when idle.

Hooks for the app:

```ts
// React Native AppState listener: flush and empty the WAL before suspension.
AppState.addEventListener("change", (state) => {
  if (state === "background") {
    void store.onBackground().catch(reportError);
  }
});

// Optional after a bulk write (like a finished Hevy import):
await store.checkpointNow(); // PASSIVE by default

// Before closing the underlying SQLite connection:
store.stopCheckpoints(); // stops the idle timer; the safety cap stays active
await store.onBackground(); // drains queued transactions and truncates the WAL
await db.closeAsync();
```

Pass `{ checkpoint: false }` to `SqliteSyncStore.open()` to leave SQLite's own auto-checkpoint enabled.

## Writing many workouts

On a phone every statement costs several native calls, so one statement per row makes a large pull or import slow. `tx.withWorkoutRows(ids, fn)` reads the workouts, entries and sets you name in a few statements, gives `fn` a transaction that answers from memory, and writes the changes in bulk when `fn` returns, or earlier if `fn` calls a method the batch doesn't handle. New outbox ops wait in memory too, until `fn` returns or something else needs the outbox. Pull pages, the record recompute and the Hevy import use it. The import opens one batch per workout, because its record check reads earlier workouts straight from SQLite. It all happens inside the surrounding transaction, so nobody sees a half-written page. `workout-batch.node.test.ts` checks that the database ends up the same as with one statement per row.

## Schema

`schema.ts` holds forward-only migrations, tracked in `PRAGMA user_version`. To change the schema, add a new entry; never edit a shipped one. Opening a database written by a newer build throws instead of guessing.

The connection runs with `journal_mode = WAL`, `synchronous = NORMAL` and `foreign_keys = ON`. A committed set survives an app crash or kill. A power cut can drop the last few commits, and in exchange a save is one WAL append with no fsync.

The data tables have no foreign keys. The sync rules keep children whose parent is gone (a pending set under a workout the server deleted), so cascades live in TypeScript, the same as in `MemorySyncStore`.

Workouts also store `started_at_ms` and `updated_at_ms`, sets store `completed_at_ms`, and reactions store `updated_at_ms`. Range queries and ordering use these integers, because wire timestamps don't all have the same number of fraction digits and so don't sort as strings.

`routines.weekdays_json` is a JSON array like `[1,4]`, ascending, `[]` when unscheduled. `routines.right_sides_json` is a JSON array too. `outbox.min_protocol` is the oldest server version that knows an op. The partial index `outbox_min_protocol` counts the ones that are waiting for a server update without scanning the outbox.

## Volume and per-side lifts

A set's volume is weight x reps x `sides`. `exercise_entries.sides` is the entry's override and is usually null, which means "use the exercise's default": the library's, or `custom_exercises.sides`. Nothing writes the default onto a row, so a corrected default also corrects old workouts.

SQL never sees the library's defaults. Queries that total volume use `VOLUME_COLUMNS_SQL` from `volume.ts` and group by exercise. SQL applies the overrides, and `groupVolumeG` applies each exercise's default in JS. There is no copy of the library in the database to go stale. Code that has the rows in memory calls `resolveEffectiveSides` and `setVolumeG`.

## Friends screen

`store.getFriendsOverview({ nowMs })` returns, for each friend in the last pull's `owners` order:

- `activity`: the same result `selectFriendActivity` gives. Training now (current exercise and completed set count) when an in-progress workout was updated within 3 hours by server time, otherwise the last finished workout.
- `lastWorkout`: duration, exercise ids in order, completed set count, PR sets with their reactions, the reactions on the workout itself, and the comment count.
- `trainedDays`: one flag per day of the week strip, set when any workout started that day. The default strip is the 7 local calendar days ending today, because whether a week starts on Monday or Sunday depends on the locale. Pass `dayBoundariesMs` for a calendar week.

Each friend costs about ten index lookups: by `owner_id` and last update time for in-progress workouts, by `owner_id` and start time for finished ones (both partial indexes pinned with `INDEXED BY`), then by `workout_id` for entries, sets, reactions and comments. Names of people who reacted and aren't friends are looked up by primary key. The benchmark checks `EXPLAIN QUERY PLAN` for every statement and fails if any of them scans a data table or reads a friend's whole workout history. The seed includes 156 abandoned unfinished workouts per friend, which the in-progress lookup must skip.

## Measured speed

`pnpm bench` runs `sqlite.node.bench.ts` (and the import and watch benchmarks). `sqlite.node.bench.ts` seeds a file with the same shape as the server perf dataset: 5 users, 3 years, a workout every other day, 49,320 sets. It runs each action 200 times and fails if p95 goes over the budget in `docs/ARCHITECTURE.md`, then logs 500 sets across 20 workouts with idle checkpoints and checks that the WAL stays small and drops to 0 bytes on `onBackground()`. The ranges below are three runs.

| Action | Budget | Measured |
|---|---|---|
| Save a set and its outbox row in one transaction | < 20 ms | 0.33 to 0.40 ms p95 |
| Open the friends screen from cache (4 friends, 2 live) | < 100 ms | 2.1 to 2.2 ms p95 |
| Apply a pull page with one changed friend workout (18 sets) | < 20 ms | 2.9 to 3.1 ms p95 |
| Live set tapped every 25 ms during a 10,000-set Hevy import (`import.node.bench.ts`) | < 20 ms p95 | 15.5 to 18.4 ms p95, 29.5 to 41.7 ms max, 53.7 to 54.1 MiB WAL peak (vs 37.2 to 40.5 ms p95 with auto-checkpoint; 79.8 to 108.6 ms max with `TRUNCATE` cap) |
| Read every achievement, find what a finish earned, or read boosts (whole history) | < 200 ms | 34.2 to 64.2 ms p95 |
| Month recap | < 25 ms | 3.7 to 4.1 ms p95 |
| Year recap | < 100 ms | 22.9 to 23.1 ms p95 |
| Year recap for 5 people | < 500 ms | 105 to 111 ms p95 |
| Long session WAL size (500 sets across 20 workouts with idle PASSIVE checkpoints) | bounded | 1.2 MiB peak, 0 B after `onBackground()` |

These numbers come from Node 24 `node:sqlite` on an AWS Graviton dev box (Linux arm64), on a file in the OS temp directory. A phone will be slower, and expo-sqlite adds a native bridge hop per statement. Measure on the slowest phone before reading these as phone numbers.
