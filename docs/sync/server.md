# Server schema and performance

Part of the [sync protocol](../sync-protocol.md). This is a sketch for the migration PR, not the migration itself. Column names follow the wire fields in snake_case.

## Tables

The accounts PR owns `users`, `devices` and tokens. Sync assumes a `users(id uuid primary key)` table and adds its own tables next to it.

```sql
-- One counter per user. Every push takes the next value.
CREATE TABLE sync_state (
  user_id uuid PRIMARY KEY REFERENCES users (id),
  rev     bigint NOT NULL DEFAULT 0
);

CREATE TABLE profiles (
  user_id      uuid PRIMARY KEY REFERENCES users (id),
  display_name text NOT NULL,
  weight_unit  text NOT NULL DEFAULT 'kg' CHECK (weight_unit IN ('kg', 'lb')),
  rev          bigint NOT NULL,
  updated_at   timestamptz NOT NULL
);

CREATE TABLE workouts (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,       -- bumped by writes to the workout, its entries and its sets
  deleted     boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL,
  title       text NOT NULL,
  notes       text,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  routine_id  uuid,
  source      text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'hevy'))
);
CREATE INDEX workouts_owner_rev ON workouts (owner_id, rev);

CREATE TABLE exercise_entries (
  id             uuid PRIMARY KEY,
  owner_id       uuid NOT NULL,
  workout_id     uuid NOT NULL REFERENCES workouts (id),
  deleted        boolean NOT NULL DEFAULT false,
  updated_at     timestamptz NOT NULL,
  exercise_id    uuid NOT NULL,
  position       integer NOT NULL,
  superset_group integer,
  rest_seconds   integer,
  notes          text
);
CREATE INDEX exercise_entries_workout ON exercise_entries (workout_id);

CREATE TABLE sets (
  id           uuid PRIMARY KEY,
  owner_id     uuid NOT NULL,
  workout_id   uuid NOT NULL REFERENCES workouts (id),
  entry_id     uuid NOT NULL REFERENCES exercise_entries (id),
  deleted      boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL,
  position     integer NOT NULL,
  type         text NOT NULL DEFAULT 'normal' CHECK (type IN ('normal', 'warmup', 'drop', 'failure')),
  weight_g     integer,
  reps         integer,
  duration_s   integer,
  distance_m   integer,
  rpe          numeric(3, 1),
  completed_at timestamptz,
  pr_kinds     text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX sets_workout ON sets (workout_id);

-- Same shape for custom_exercises, routines, routine_folders, body_weights:
--   id uuid PRIMARY KEY, owner_id uuid NOT NULL, rev bigint NOT NULL,
--   deleted boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL,
--   then the entity's fields. routines.exercises is jsonb.
-- Each gets: CREATE INDEX <table>_owner_rev ON <table> (owner_id, rev);

CREATE TABLE reactions (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL,         -- who reacted
  target_owner_id uuid NOT NULL,         -- owner of the workout
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  set_id          uuid NOT NULL REFERENCES sets (id),
  removed         boolean NOT NULL DEFAULT false,
  rev             bigint NOT NULL,
  updated_at      timestamptz NOT NULL
);
CREATE INDEX reactions_owner_rev ON reactions (owner_id, rev);

-- Two rows per friendship.
CREATE TABLE friendships (
  user_id    uuid NOT NULL REFERENCES users (id),
  friend_id  uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE invites (
  token_hash  bytea PRIMARY KEY,         -- sha256 of the token
  inviter_id  uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  accepted_by uuid REFERENCES users (id),
  accepted_at timestamptz
);

-- Operation results, for idempotent retries.
CREATE TABLE applied_ops (
  user_id    uuid NOT NULL,
  op_id      uuid NOT NULL,
  status     text NOT NULL,              -- 'applied' | 'rejected'
  code       text,
  rev        bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX applied_ops_created ON applied_ops (created_at);
```

Notes:

- `owner_id` on entries and sets is copied from the workout, so an ownership check never needs a join.
- Entries and sets have no `rev`. Pull finds them through their workout. Their `deleted` flag exists so a later write to a deleted ID gets `deleted`, not a fresh create.
- `pr_kinds` and `CHECK` constraints use `text`, not Postgres enums. Widening a `CHECK` is a plain `ALTER TABLE`. Changing an enum is harder.
- `sync_state` gets a row when the user signs up (accounts PR), or lazily on first push with `INSERT ... ON CONFLICT DO NOTHING`.
- A nightly job deletes `applied_ops` rows older than 90 days, using `applied_ops_created` (open question 4).
- Tombstones are never purged in month one (open question 5).

## The queries that matter

### Push

Per op: one primary-key lookup in `applied_ops`, one primary-key lookup of the row (and its parent for children), one `INSERT ... ON CONFLICT (id) DO UPDATE` with only the patched columns, one `UPDATE workouts SET rev, updated_at` for children, one `INSERT` into `applied_ops`. All by primary key. Send them as one pgx batch per op, or better, one batch for the whole push.

None of these get slower as history grows, apart from B-tree depth.

### Pull

One `REPEATABLE READ` read-only transaction:

```sql
-- 1. Owners
SELECT friend_id FROM friendships WHERE user_id = $me;

-- 2. Fast path
SELECT user_id, rev FROM sync_state WHERE user_id = ANY($owners);

-- 3. Changed workouts, all owners at once. $owners and $revs are parallel arrays from the cursor.
SELECT w.*
FROM unnest($owners::uuid[], $revs::bigint[]) AS c(owner_id, rev)
JOIN LATERAL (
  SELECT * FROM workouts w
  WHERE w.owner_id = c.owner_id AND w.rev > c.rev
  ORDER BY w.rev
  LIMIT $limit
) w ON true;

-- 4. Children of the live workouts from step 3
SELECT * FROM exercise_entries WHERE workout_id = ANY($ids) AND NOT deleted;
SELECT * FROM sets             WHERE workout_id = ANY($ids) AND NOT deleted;
-- For friends' workouts, add: AND completed_at IS NOT NULL (sets),
-- and drop entries with no completed sets in Go.

-- 5. Same as 3 for custom_exercises (all owners), routines, routine_folders,
--    body_weights (self only), reactions (self, plus friends WHERE target_owner_id = $me).
```

Each step 3 and 5 query is an index range scan on `(owner_id, rev)` that reads only changed rows. Step 4 is an index scan on `workout_id` for at most a page of workouts. Send them as one pgx batch so a pull is one round trip.

The `LIMIT $limit` per owner bounds each scan. The Go code then cuts the page for each owner:

1. The invariant: `cursor[owner] = R` means this page and earlier ones held every visible row of that owner with `rev <= R`.
2. For each table query that returned exactly `$limit` rows for the owner, its last `rev` may be partial. Let `R` be the smallest such last `rev` minus one, or the owner's `sync_state.rev` if no query hit its limit.
3. Merge the owner's rows from all tables by `rev`, and stop at the page size, only at a `rev` boundary. Lower `R` to the last full `rev` kept.
4. Drop rows with `rev > R`. If that leaves nothing for an owner that has changes, query that owner's next single `rev` with no limit. One push writes at most 200 ops, so one `rev` is bounded.

### Live hub

No query per message. Friend sets are cached in memory.

## Performance budget

ARCHITECTURE.md's target is server p95 under 50 ms for push and pull. Measured inside the handler, from request read to response written, on the self-hosting box (a Raspberry Pi 5 counts).

| Request | Budget, p95 |
|---|---|
| Pull, nothing changed (fast path) | 5 ms |
| Pull, one friend's in-progress workout changed | 15 ms |
| Push, 1 to 10 ops (logging a set) | 15 ms |
| Push, 200 ops (import batch) | 150 ms. Imports are exempt from the 50 ms target. |
| Pull, full page of 1,000 to 2,000 rows (first sync) | 150 ms. First sync is exempt too. |

What has to stay cheap as history grows to years:

- **Steady-state pull** must read only changed rows. Every query is a range scan on `(owner_id, rev)` or `workout_id`. No query may filter on `started_at`, scan all of a user's sets, or count rows. Add a benchmark with 3 years of seeded data for 5 users (about 50,000 sets) and fail CI if the fast-path or one-workout pull regresses past budget.
- **`applied_ops`** is the one table that grows with every op, about 100 rows per workout. The 90-day purge keeps it near 50,000 rows for our group. The primary-key lookup is fine either way.
- **Whole-workout pulls** cost about 30 set rows each time a friend completes a set. Fine at our size. If someone logs a 200-set workout, it's still one index scan.
- **First sync** is O(history) and paged. It's the only request that is.

The per-user counter lock means one user's pushes run one at a time. Different users never wait on each other. For four people this is never the bottleneck.

## Migration notes

These follow `server/internal/db/migrations/README.md`.

- The first sync migration only adds tables. Safe.
- Every new entity field later is a new nullable or defaulted column plus a `protocolVersion` bump. Never `NOT NULL` without a default.
- Adding a set type means replacing the `CHECK` constraint. An older server rolled back onto that database still only writes old values, so it's safe. Removing one is a breaking change.
- Indexes: `CREATE INDEX CONCURRENTLY` can't run in a migration transaction. At our size (tens of thousands of rows) a plain `CREATE INDEX` takes well under a second, so use it. If a table ever gets big enough to matter, add the index by hand first, then a migration with `CREATE INDEX IF NOT EXISTS`.
- Never rename a column that a wire field maps to. Add the new one, write both, and drop the old one a release later.
- The foreign keys from `sets` and `exercise_entries` to `workouts` work because the parent is created first, in the same push or an earlier one. The outbox order guarantees that. Tombstones are rows, so nothing is ever physically deleted out from under a foreign key.
