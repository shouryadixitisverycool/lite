# Server schema and performance

Part of the [sync protocol](../sync-protocol.md). This is a sketch for the migration PR, not the migration itself. Column names follow the wire fields in snake_case.

## Tables

The accounts PR owns `users`, `devices` and tokens. Sync assumes a `users(id uuid primary key)` table and adds its own tables next to it.

```sql
-- Single row identifying this database instance. Regenerate on restore from backup.
CREATE TABLE server_meta (
  id    integer PRIMARY KEY CHECK (id = 1),
  epoch uuid NOT NULL
);

-- Two counters per user. Every push takes the next rev. Pushes that change
-- something friends can see also take the next friend_rev.
CREATE TABLE sync_state (
  user_id    uuid PRIMARY KEY REFERENCES users (id),
  rev        bigint NOT NULL DEFAULT 0,
  friend_rev bigint NOT NULL DEFAULT 1
);

CREATE TABLE profiles (
  user_id      uuid PRIMARY KEY REFERENCES users (id),
  display_name text NOT NULL,
  weight_unit  text NOT NULL DEFAULT 'kg' CHECK (weight_unit IN ('kg', 'lb')),
  private_by_default boolean NOT NULL DEFAULT false, -- 0008. Only its owner may read it.
  rev          bigint NOT NULL,
  updated_at   timestamptz NOT NULL
);

CREATE TABLE workouts (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,       -- bumped by writes to the workout and anything in it
  deleted     boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL,
  title       text NOT NULL,
  notes       text,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  routine_id  uuid,
  source      text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'hevy')),
  private     boolean NOT NULL DEFAULT false,
  friend_rev  bigint                 -- place in the stream friends read, NULL if never visible
);
CREATE INDEX workouts_owner_rev ON workouts (owner_id, rev);
CREATE INDEX workouts_owner_friend_rev ON workouts (owner_id, friend_rev);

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
  sides          integer CHECK (sides IN (1, 2)),  -- null: the exercise's default
  notes          text
);
CREATE INDEX exercise_entries_workout ON exercise_entries (workout_id);
CREATE INDEX exercise_entries_owner_exercise ON exercise_entries (owner_id, exercise_id);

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
  pr_kinds     text[] NOT NULL DEFAULT '{}',
  side               text CHECK (side IN ('left', 'right', 'leftOnly', 'rightOnly')),
  other_weight_g     integer CHECK (other_weight_g BETWEEN -500000 AND 1000000),
  other_reps         integer CHECK (other_reps BETWEEN 0 AND 1000),
  other_completed_at timestamptz
);
CREATE INDEX sets_workout ON sets (workout_id);

-- Same shape for custom_exercises, routines, routine_folders, body_weights:
--   id uuid PRIMARY KEY, owner_id uuid NOT NULL, rev bigint NOT NULL,
--   deleted boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL,
--   then the entity's fields. routines.exercises is jsonb.
--   routines.weekdays is integer[] NOT NULL DEFAULT '{}', with a CHECK for 1 to 7.
--   routines.right_sides is jsonb NOT NULL DEFAULT '[]'.
--   custom_exercises.sides is integer NOT NULL DEFAULT 1 CHECK (sides IN (1, 2)).
--   custom_exercises.friend_rev is bigint, with an index on (owner_id, friend_rev).
-- Each gets: CREATE INDEX <table>_owner_rev ON <table> (owner_id, rev);

CREATE TABLE reactions (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL,         -- who reacted
  target_owner_id uuid NOT NULL,         -- owner of the workout
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  set_id          uuid NOT NULL REFERENCES sets (id),
  removed         boolean NOT NULL DEFAULT false,
  rev             bigint NOT NULL,       -- the reactor's, for clients on versions 1 and 2
  updated_at      timestamptz NOT NULL,
  emoji           text NOT NULL DEFAULT '👏'
);
CREATE INDEX reactions_owner_rev ON reactions (owner_id, rev);
CREATE INDEX reactions_workout ON reactions (workout_id);

-- Reactions to a whole workout.
CREATE TABLE workout_reactions (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL REFERENCES users (id),
  target_owner_id uuid NOT NULL REFERENCES users (id),
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  emoji           text NOT NULL,
  removed         boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL
);
CREATE INDEX workout_reactions_workout ON workout_reactions (workout_id);
CREATE INDEX workout_reactions_owner_target ON workout_reactions (owner_id, target_owner_id);

CREATE TABLE comments (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL REFERENCES users (id),  -- the author
  target_owner_id uuid NOT NULL REFERENCES users (id),  -- owner of the workout
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  text            text NOT NULL,         -- blanked on delete
  deleted         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL
);
CREATE INDEX comments_workout_owner ON comments (workout_id, owner_id);
CREATE INDEX comments_owner_target ON comments (owner_id, target_owner_id);

-- 0009. The note a user keeps on an exercise. Only its owner may read it.
CREATE TABLE exercise_notes (
  id          uuid PRIMARY KEY,          -- made from owner_id and exercise_id
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,
  updated_at  timestamptz NOT NULL,
  exercise_id uuid NOT NULL,
  text        text,                      -- NULL once cleared
  UNIQUE (owner_id, exercise_id)
);
CREATE INDEX exercise_notes_owner_rev ON exercise_notes (owner_id, rev);

-- 0012. How a user does an exercise. Only its owner may read it.
CREATE TABLE exercise_settings (
  id          uuid PRIMARY KEY,          -- made from owner_id and exercise_id
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,
  updated_at  timestamptz NOT NULL,
  exercise_id uuid NOT NULL,
  done_as     text NOT NULL CHECK (done_as IN ('once', 'each', 'leftRight', 'left', 'right')),
  UNIQUE (owner_id, exercise_id)
);
CREATE INDEX exercise_settings_owner_rev ON exercise_settings (owner_id, rev);

-- 0013. How far a user has read their notifications. Only its owner may read it.
CREATE TABLE inbox_marks (
  id         uuid PRIMARY KEY,           -- made from owner_id and key
  owner_id   uuid NOT NULL REFERENCES users (id),
  rev        bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  key        text NOT NULL,
  seen_at    timestamptz,
  cleared_at timestamptz,
  UNIQUE (owner_id, key)
);
CREATE INDEX inbox_marks_owner_rev ON inbox_marks (owner_id, rev);

-- Two rows per friendship.
CREATE TABLE friendships (
  user_id    uuid NOT NULL REFERENCES users (id),
  friend_id  uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  since_rev  bigint,             -- the friend's friend_rev when it began, NULL before version 3
  invited    boolean NOT NULL DEFAULT false, -- 0013. friend_id accepted user_id's invite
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
  code       text,                       -- rejection code
  deleted_entity text,                   -- for code 'deleted'
  deleted_id     uuid,                   -- for code 'deleted'
  message    text,
  rev        bigint,                     -- NULL for rejections
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX applied_ops_created ON applied_ops (created_at);
```

Notes:

- `owner_id` on entries and sets is copied from the workout, so an ownership check never needs a join.
- Entries, sets, workout reactions and comments have no `rev`. Pull finds them through their workout. Their `deleted` flag exists so a later write to a deleted ID gets `deleted`, not a fresh create.
- `pr_kinds` and `CHECK` constraints use `text`, not Postgres enums. Widening a `CHECK` is a plain `ALTER TABLE`. Changing an enum is harder.
- Sign-up (accounts PR) creates the `profiles` row with `rev = 1` and the `sync_state` row with `rev = 1`, so a new device's first pull sees the profile. Signing up with a code a user made usually also befriends that user, which bumps the new user's `rev` to 2. It stays 1 when there's no friendship, for example when the code was made without a friendship or the creator is at the friend limit (see [registering with a server invite](push-pull.md#registering-with-a-server-invite)). Code that bumps a counter still runs `INSERT ... ON CONFLICT DO NOTHING` first, and pull treats a missing row as tip 0.
- The first sync migration inserts the single `server_meta` row with a random UUID `epoch`. Any restore from a database backup must run `UPDATE server_meta SET epoch = gen_random_uuid()` before serving traffic, so clients whose cursors predate the restore get `reset: true` even if `rev` has already caught up.
- A nightly job deletes `applied_ops` rows older than 90 days, using `applied_ops_created` (decision 4).
- Tombstones are never purged in month one (decision 5).

## The queries that matter

### Push

Per op: one primary-key lookup in `applied_ops`, one primary-key lookup of the row (and its parent for children), one `INSERT` for a create or one `UPDATE` of only the patched columns for a patch (not `INSERT ... ON CONFLICT`, whose `NOT NULL` checks fail on a partial patch). Per push: one `INSERT` into `applied_ops` for all applied ops and one for all rejected ops, and one `UPDATE workouts` for each group of workouts that needs the same stamps (`rev`, `updated_at`, `friend_rev`). All by primary key. Ops depend on earlier ops in the same push, so use two round trips: one pgx batch that reads `applied_ops` and every referenced row and parent, validation in Go (tracking rows created or deleted earlier in the push), then one pgx batch with every write. A push with reactions or comments first looks up which friends' counters to lock, and one that creates or edits a custom exercise checks afterwards whether friends can see it. Each is one more round trip. See [push-pull.md](push-pull.md#what-the-server-does).

None of these get slower as history grows, apart from B-tree depth.

### Pull

One `REPEATABLE READ` read-only transaction. The algorithm is in [push-pull.md](push-pull.md#the-cursor). This is how to run it cheaply.

**Round trip 1:** epoch, owners and tips.

```sql
SELECT epoch FROM server_meta WHERE id = 1;
-- owners: self first (friendsSince null), then friends
SELECT display_name FROM profiles WHERE user_id = $me;
SELECT f.friend_id, f.created_at, f.since_rev, f.invited, p.display_name
FROM friendships f JOIN profiles p ON p.user_id = f.friend_id
WHERE f.user_id = $me
ORDER BY f.friend_id;
SELECT user_id, CASE WHEN user_id = $me THEN rev ELSE friend_rev END
FROM sync_state WHERE user_id = ANY($me || $friends);
-- An owner with no sync_state row has tip 0.
```

If the cursor's `e` doesn't match `server_meta.epoch`, or any cursor value is above its owner's tip (the server was restored from a backup), answer as for an unparseable cursor: start from no cursor and set `reset: true`.

If every owner is at its tip, stop here and return the fast-path response from [push-pull.md](push-pull.md#the-cursor): `serverTime`, `owners` (self included), `profile: null`, empty lists (`people` too, for version 3), the cursor as it is after dropping non-owners, `hasMore: false`. Most pulls take this path.

**Then, for one owner at a time, chunks.** A chunk for owner X starting at cursor `c`:

```sql
-- One pgx batch. N = 20 for workouts, 200 for the other tables.
-- self:
SELECT * FROM workouts         WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 21;
SELECT * FROM custom_exercises WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201;
SELECT * FROM profiles         WHERE user_id  = $x AND rev > $c;
SELECT * FROM routines         WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201;
SELECT * FROM routine_folders  WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201;
SELECT * FROM body_weights     WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201;
SELECT * FROM exercise_notes   WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201; -- self only, version 5
SELECT * FROM exercise_settings WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201; -- self only, version 7
SELECT * FROM inbox_marks      WHERE owner_id = $x AND rev > $c ORDER BY rev LIMIT 201; -- self only, version 8
-- self, versions 1 and 2 only, without those on private workouts:
SELECT * FROM reactions        WHERE owner_id = $x AND rev > $c
  AND (SELECT NOT private FROM workouts w WHERE w.id = workout_id) ORDER BY rev LIMIT 201;
-- friends. A hidden workout becomes a tombstone, if it went away after the friendship began:
SELECT *, private OR deleted AS gone FROM workouts
WHERE owner_id = $x AND friend_rev > $c AND (NOT (private OR deleted) OR friend_rev > $since)
ORDER BY friend_rev LIMIT 21;
SELECT * FROM custom_exercises WHERE owner_id = $x AND friend_rev > $c ORDER BY friend_rev LIMIT 201;
-- then keep only the exercises a visible workout has a completed set of.
```

In Go:

1. **No query was cut** (none returned N + 1 rows). Keep every row. The new cursor for X is X's tip. This also covers a chunk with no rows at all, for example when your only change since `c` was an invite accept.
2. **Some query was cut.** Rows at its last `rev` may be incomplete. Let `hi` be the smallest last `rev` among the cut queries. Keep rows with `rev < hi`. They're complete, because every table returned all its rows below `hi`. The new cursor is `hi - 1`.
3. **Some query was cut and step 2 kept nothing**, because one `rev` holds more than N rows in some table. Run the same queries, with the same owner and visibility filters, for `rev = hi` and no limit, and keep those. The new cursor is `hi`. One `rev` is usually at most 200 top-level rows (one push). An unfriend takes a new value for every 20 workouts it changes. It can still stamp more than 200 of the reactions that versions 1 and 2 read in one `rev`, which is fine because this query has no limit.
4. Kept rows with `deleted = true` (workouts, routines, folders, body weights) go into the response's `deleted` list as `{entity, id, ownerId}`, never into the entity lists. Load children for the kept workouts that aren't deleted, in round trip:

```sql
SELECT * FROM exercise_entries WHERE workout_id = ANY($ids) AND NOT deleted;
SELECT * FROM sets             WHERE workout_id = ANY($ids) AND NOT deleted;
-- For a friend's workouts: sets AND completed_at IS NOT NULL,
-- and drop entries with no completed sets in Go.
SELECT * FROM reactions         WHERE workout_id = ANY($ids) AND NOT removed;
SELECT * FROM workout_reactions WHERE workout_id = ANY($ids) AND NOT removed;
SELECT * FROM comments          WHERE workout_id = ANY($ids) AND NOT deleted;
```

A friend's chunk then loads the owner's custom exercises that the kept entries use. After the last chunk, one query by primary key gets the names for `people`.

Then add the chunk to the page. Continue with the same owner, or the next owner once X reaches its tip, until the page holds at least `limit` rows.

Each query is an index range scan on `(owner_id, rev)`, `(owner_id, friend_rev)` or `workout_id` that reads at most one chunk. A steady-state pull with one changed workout is three round trips: tips, one chunk, children. A first-sync page of 1,000 rows is around 2 chunks per owner, each two round trips.

### Live hub

No query per message. Friend sets are cached in memory.

## Performance budget

ARCHITECTURE.md's target is server p95 under 50 ms for push and pull. Measured inside the handler, from request read to response written, on the self-hosting box (a Raspberry Pi 5 counts).

| Request | Budget, p95 |
|---|---|
| Pull, nothing changed (fast path) | 5 ms |
| Pull, one friend's in-progress workout changed (3 round trips) | 15 ms |
| Push, 1 to 10 ops (logging a set) | 15 ms |
| Push, 200 ops (import batch) | 150 ms. Imports are exempt from the 50 ms target. |
| Pull, full page of 1,000 to 2,000 rows (first sync) | 150 ms. First sync is exempt too. |

What has to stay cheap as history grows to years:

- **Steady-state pull** must read only changed rows. Every query is a range scan on `(owner_id, rev)`, `(owner_id, friend_rev)` or `workout_id`, or a primary-key lookup. No query may filter on `started_at`, scan all of a user's sets, or count rows. Add a benchmark with 3 years of seeded data for 5 users (about 50,000 sets) and fail CI if the fast-path or one-workout pull regresses past budget.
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
- `0006_social.sql` only adds, so the previous release runs against it, but that release would send private workouts to friends. [social.md](social.md#migration) says what to do after a rollback.
- `0008_private_by_default.sql` only adds a defaulted column. The previous release ignores it, so after a rollback a workout from a phone that leaves `private` out is shared again. The current app sends `private: true` itself.
- `0009_exercise_notes.sql` only adds a table. The previous release never reads it, and phones keep their notes and hold new edits until the server is updated again.
- `0010_split_sets.sql` only adds nullable and defaulted columns. After a rollback the previous release answers with the first side and rejects the new fields, so the app holds them until the server is updated again.
- `0012_exercise_settings.sql` only adds a table. The previous release never reads it, and phones keep their settings and hold new edits until the server is updated again.
- `0013_inbox.sql` only adds a table and a defaulted column. The previous release never reads them. A friendship made after a rollback counts as not `invited`, so the inviter doesn't hear about it.
- Never rename a column that a wire field maps to. Add the new one, write both, and drop the old one a release later.
- The foreign keys from `sets` and `exercise_entries` to `workouts` work because the parent is created first, in the same push or an earlier one. The outbox order guarantees that. Tombstones are rows, so nothing is ever physically deleted out from under a foreign key.
