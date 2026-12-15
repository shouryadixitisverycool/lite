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
- Don't call `read()`, `getFriendsOverview()` or `transaction()` inside a `transaction()` or `read()` callback. They share one queue, so the inner call waits for the outer one, which waits for it, and neither finishes. Refresh the screen after the save resolves. Inside `read()`, use `readFriendsOverview(db, options)`.

In Node, wrap `node:sqlite` with `createNodeSqliteDriver(new DatabaseSync(path))`.

## Schema

`schema.ts` holds forward-only migrations, tracked in `PRAGMA user_version`. To change the schema, add a new entry; never edit a shipped one. Opening a database written by a newer build throws instead of guessing.

The connection runs with `journal_mode = WAL`, `synchronous = NORMAL` and `foreign_keys = ON`. A committed set survives an app crash or kill. A power cut can drop the last few commits, and in exchange a save is one WAL append with no fsync.

The data tables have no foreign keys. The sync rules keep children whose parent is gone (a pending set under a workout the server deleted), so cascades live in TypeScript, the same as in `MemorySyncStore`.

Workouts also store `started_at_ms` and `updated_at_ms`, sets store `completed_at_ms`, and reactions store `updated_at_ms`. Range queries and ordering use these integers, because wire timestamps don't all have the same number of fraction digits and so don't sort as strings.

## Friends screen

`store.getFriendsOverview({ nowMs })` returns, for each friend in the last pull's `owners` order:

- `activity`: the same result `selectFriendActivity` gives. Training now (current exercise and completed set count) when an in-progress workout was updated within 3 hours by server time, otherwise the last finished workout.
- `lastWorkout`: duration, exercise ids in order, completed set count, and PR sets with their reactions that aren't removed.
- `trainedDays`: one flag per day of the week strip, set when any workout started that day. The default strip is the 7 local calendar days ending today, because whether a week starts on Monday or Sunday depends on the locale. Pass `dayBoundariesMs` for a calendar week.

Each friend costs about ten index lookups: by `owner_id` and last update time for in-progress workouts, by `owner_id` and start time for finished ones (both partial indexes pinned with `INDEXED BY`), then by `workout_id` for entries, sets and reactions. The benchmark checks `EXPLAIN QUERY PLAN` for every statement and fails if any of them scans a data table or reads a friend's whole workout history. The seed includes 156 abandoned unfinished workouts per friend, which the in-progress lookup must skip.

## Measured speed

`sqlite-bench.node.test.ts` seeds a file with the same shape as the server perf dataset: 5 users, 3 years, a workout every other day, 49,320 sets. It then runs each action 200 times and fails if p95 goes over the budget in `docs/ARCHITECTURE.md`. The ranges below are three runs.

| Action | Budget | p95 |
|---|---|---|
| Save a set and its outbox row in one transaction | < 20 ms | 0.34–0.39 ms |
| Open the friends screen from cache (4 friends, 2 live) | < 100 ms | 2.1–2.4 ms |
| Apply a pull page with one changed friend workout (18 sets) | < 20 ms | 3.3–5.5 ms |

These numbers come from Node 24 `node:sqlite` on an AWS Graviton dev box (Linux arm64), on a file in the OS temp directory. A phone will be slower, and expo-sqlite adds a native bridge hop per statement. Measure on the slowest phone before reading these as phone numbers.
