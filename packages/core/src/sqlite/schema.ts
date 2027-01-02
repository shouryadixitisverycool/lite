import type { SqlDatabase } from "./driver.ts";

export interface SqliteMigration {
  /** Written to `PRAGMA user_version` once `sql` commits. Starts at 1, no gaps. */
  version: number;
  sql: string;
}

/**
 * Forward-only migrations. Never edit a shipped entry: phones already ran it.
 * Add a new entry with the next version instead.
 *
 * Conventions:
 * - Booleans are INTEGER 0/1. Arrays and nested objects are JSON TEXT.
 * - `*_ms` columns hold `Date.parse()` of the matching ISO timestamp so
 *   ordering and range queries use integers. Wire timestamps don't all have
 *   the same number of fraction digits, so the strings don't sort reliably.
 * - Data tables have no FOREIGN KEY clauses. The sync rules keep children
 *   whose parent is missing (a pending set under a workout the server
 *   deleted, a local set logged before its entry row lands), and the store
 *   owns cascade logic in TypeScript, as `MemorySyncStore` does.
 * - Rowid tables on purpose: `ORDER BY rowid` matches `MemorySyncStore`'s
 *   Map insertion order, and upserts use ON CONFLICT DO UPDATE to keep rowid.
 *   A single-column index such as `sets (workout_id)` already ends in rowid,
 *   so `WHERE workout_id = ? ORDER BY rowid` needs no sort step.
 */
export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE sync_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor TEXT,
  last_protocol_version INTEGER,
  first_sync_done INTEGER NOT NULL DEFAULT 0,
  pending_pr_recompute INTEGER NOT NULL DEFAULT 0,
  server_clock_offset_ms INTEGER NOT NULL DEFAULT 0,
  hevy_deleted_skipped_ids_json TEXT NOT NULL DEFAULT '[]'
);
INSERT INTO sync_meta (id) VALUES (1);

-- The owners list from the last pull page, in server order.
CREATE TABLE owners (
  user_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  self INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  friends_since TEXT
);

-- Every owner_id that has ever been written to a data table and not yet
-- pruned. Lets an unfriend prune delete by owner through the owner_id
-- indexes instead of scanning every table with NOT IN.
CREATE TABLE known_owners (
  owner_id TEXT PRIMARY KEY
);

CREATE TABLE outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT NOT NULL UNIQUE,
  entity TEXT NOT NULL,
  row_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  fields_json TEXT,
  created_at INTEGER NOT NULL,
  -- Local-only parent hints, JSON so "absent" and "null" both round-trip.
  ancestry_json TEXT
);
CREATE INDEX outbox_row_id ON outbox (row_id);

CREATE TABLE sync_errors (
  id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  row_id TEXT NOT NULL,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sync_errors_row_id ON sync_errors (row_id);

CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  weight_unit TEXT NOT NULL,
  updated_at TEXT,
  sync_error INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE workouts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  updated_at_ms INTEGER,
  title TEXT NOT NULL,
  notes TEXT,
  started_at TEXT NOT NULL,
  started_at_ms INTEGER,
  finished_at TEXT,
  routine_id TEXT,
  source TEXT NOT NULL,
  sync_error INTEGER NOT NULL DEFAULT 0
);
-- History and week strip: newest first per owner, range by start time.
CREATE INDEX workouts_owner_started ON workouts (owner_id, started_at_ms DESC);
-- Training now: in-progress workouts per owner, by last server update, so
-- abandoned workouts that never finished fall outside the range lookup.
CREATE INDEX workouts_owner_in_progress ON workouts (owner_id, updated_at_ms)
  WHERE finished_at IS NULL;
-- Last finished workout per owner.
CREATE INDEX workouts_owner_finished ON workouts (owner_id, started_at_ms DESC, id DESC)
  WHERE finished_at IS NOT NULL;

CREATE TABLE exercise_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workout_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  superset_group INTEGER,
  rest_seconds INTEGER,
  notes TEXT,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX exercise_entries_workout ON exercise_entries (workout_id);
CREATE INDEX exercise_entries_owner ON exercise_entries (owner_id);

CREATE TABLE sets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workout_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  type TEXT NOT NULL,
  weight_g INTEGER,
  reps INTEGER,
  duration_s INTEGER,
  distance_m INTEGER,
  rpe REAL,
  completed_at TEXT,
  completed_at_ms INTEGER,
  pr_kinds_json TEXT NOT NULL DEFAULT '[]',
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sets_workout ON sets (workout_id);
CREATE INDEX sets_entry ON sets (entry_id);
CREATE INDEX sets_owner ON sets (owner_id);

CREATE TABLE custom_exercises (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  equipment TEXT,
  primary_muscles_json TEXT NOT NULL DEFAULT '[]',
  secondary_muscles_json TEXT NOT NULL DEFAULT '[]',
  archived INTEGER NOT NULL DEFAULT 0,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX custom_exercises_owner ON custom_exercises (owner_id);

CREATE TABLE routine_folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX routine_folders_owner ON routine_folders (owner_id);

CREATE TABLE routines (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  name TEXT NOT NULL,
  folder_id TEXT,
  position INTEGER NOT NULL,
  notes TEXT,
  exercises_json TEXT NOT NULL DEFAULT '[]',
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX routines_owner ON routines (owner_id);
CREATE INDEX routines_folder ON routines (folder_id);

CREATE TABLE body_weights (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  measured_at TEXT NOT NULL,
  weight_g INTEGER NOT NULL,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX body_weights_owner ON body_weights (owner_id);

CREATE TABLE reactions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  target_owner_id TEXT,
  updated_at TEXT,
  updated_at_ms INTEGER,
  workout_id TEXT NOT NULL,
  set_id TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX reactions_workout ON reactions (workout_id);
CREATE INDEX reactions_set ON reactions (set_id);
CREATE INDEX reactions_owner ON reactions (owner_id);
`,
  },
  {
    version: 2,
    // Watch commands the phone has handled (live-and-watch.md, "How a watch
    // tap reaches the outbox"). Local only: pulls and resets never touch it.
    // seq gives insertion order for pruning to the newest 500 and for the
    // `handled` list. The partial index serves the "newer msgId applied to
    // this set" check, which only counts ok rows.
    sql: `
CREATE TABLE watch_inbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id TEXT NOT NULL UNIQUE,
  set_id TEXT,
  ok INTEGER NOT NULL,
  reason TEXT,
  handled_at INTEGER NOT NULL
);
CREATE INDEX watch_inbox_set_ok ON watch_inbox (set_id, msg_id) WHERE ok = 1;
`,
  },
  {
    version: 3,
    // Serves PR detection's prior-workout max query without scanning every
    // workout or entry for the user.
    sql: `
CREATE INDEX exercise_entries_owner_exercise ON exercise_entries (owner_id, exercise_id);
`,
  },
  {
    version: 4,
    // Serves incoming reactions feed for the signed-in owner, newest first,
    // without scanning the reactions table or sorting in a temp B-tree.
    sql: `
CREATE INDEX reactions_target_active ON reactions (target_owner_id, updated_at_ms DESC, id DESC)
  WHERE removed = 0;
`,
  },
  {
    version: 5,
    // Per-side lifts. A null entry `sides` means "use the exercise's default",
    // resolved at read time (library/sides.ts), so old rows need no backfill.
    sql: `
ALTER TABLE exercise_entries ADD COLUMN sides INTEGER;
ALTER TABLE custom_exercises ADD COLUMN sides INTEGER NOT NULL DEFAULT 1;
`,
  },
  {
    version: 6,
    // Reactions to whole workouts, comments and private workouts
    // (docs/sync/social.md). `reactions` is rebuilt because SQLite can't drop
    // NOT NULL from set_id. Reactions and comments belong with the workout's
    // owner, so known_owners tracks target_owner_id for them.
    sql: `
ALTER TABLE workouts ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_meta ADD COLUMN activity_seen_ms INTEGER;

CREATE TABLE reactions_v6 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  target_owner_id TEXT,
  updated_at TEXT,
  updated_at_ms INTEGER,
  workout_id TEXT NOT NULL,
  set_id TEXT,
  emoji TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  sync_error INTEGER NOT NULL DEFAULT 0
);
INSERT INTO reactions_v6
  (id, owner_id, target_owner_id, updated_at, updated_at_ms, workout_id, set_id, emoji, removed, sync_error)
SELECT r.id, r.owner_id,
  COALESCE(r.target_owner_id, (SELECT w.owner_id FROM workouts w WHERE w.id = r.workout_id)),
  r.updated_at, r.updated_at_ms, r.workout_id, r.set_id, '👏', r.removed, r.sync_error
FROM reactions r ORDER BY r.rowid;
DROP TABLE reactions;
ALTER TABLE reactions_v6 RENAME TO reactions;
CREATE INDEX reactions_workout ON reactions (workout_id);
CREATE INDEX reactions_owner ON reactions (owner_id);
CREATE INDEX reactions_target_active ON reactions (target_owner_id, updated_at_ms DESC, id DESC)
  WHERE removed = 0;
INSERT OR IGNORE INTO known_owners (owner_id)
  SELECT DISTINCT target_owner_id FROM reactions WHERE target_owner_id IS NOT NULL;

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  target_owner_id TEXT,
  workout_id TEXT NOT NULL,
  text TEXT NOT NULL,
  -- NULL until the server has it.
  created_at TEXT,
  created_at_ms INTEGER,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX comments_workout ON comments (workout_id);
CREATE INDEX comments_owner ON comments (owner_id);
CREATE INDEX comments_target ON comments (target_owner_id, created_at_ms DESC, id DESC);

-- Names of people who reacted or commented and may not be friends.
CREATE TABLE people (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL
);
`,
  },
  {
    version: 7,
    // Routine weekdays. Existing routines stay unscheduled. `min_protocol` is
    // the oldest server version that knows an op; the partial index counts the
    // few ops that may have to wait without scanning the outbox.
    sql: `
ALTER TABLE routines ADD COLUMN weekdays_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE outbox ADD COLUMN min_protocol INTEGER NOT NULL DEFAULT 1;
CREATE INDEX outbox_min_protocol ON outbox (min_protocol) WHERE min_protocol > 1;
`,
  },
  {
    version: 8,
    // Whether new workouts start as "Only me" (docs/sync/social.md, "The default").
    sql: `
ALTER TABLE profiles ADD COLUMN private_by_default INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 9,
    // Lasting notes on exercises (docs/sync/data-model.md, "exerciseNote").
    // `text` is NULL once cleared.
    sql: `
CREATE TABLE exercise_notes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  exercise_id TEXT NOT NULL,
  text TEXT,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX exercise_notes_owner ON exercise_notes (owner_id, exercise_id);
`,
  },
  {
    version: 10,
    // The left and right side of a set (docs/sync/data-model.md, "Split sets").
    // Existing sets and routines stay even.
    sql: `
ALTER TABLE sets ADD COLUMN side TEXT;
ALTER TABLE sets ADD COLUMN other_weight_g INTEGER;
ALTER TABLE sets ADD COLUMN other_reps INTEGER;
ALTER TABLE sets ADD COLUMN other_completed_at TEXT;
ALTER TABLE routines ADD COLUMN right_sides_json TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    version: 11,
    // Which side of a split set a watch command was for.
    sql: `
ALTER TABLE watch_inbox ADD COLUMN side TEXT;
`,
  },
  {
    version: 12,
    // How you do an exercise (docs/sync/data-model.md, "exerciseSetting").
    // Without a row it's what you did last (sqlite/exercise-settings.ts).
    sql: `
CREATE TABLE exercise_settings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  exercise_id TEXT NOT NULL,
  done_as TEXT NOT NULL,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX exercise_settings_owner ON exercise_settings (owner_id, exercise_id);
`,
  },
  {
    version: 13,
    // How far notifications have been read (docs/sync/data-model.md,
    // "inboxMark"), and who accepted your invite. `invited` is NULL until a
    // server says. A phone that has synced may be halfway through a pull, and
    // the next one to finish says it isn't.
    sql: `
CREATE TABLE inbox_marks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  updated_at TEXT,
  key TEXT NOT NULL,
  seen_ms INTEGER,
  cleared_ms INTEGER,
  sync_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX inbox_marks_owner ON inbox_marks (owner_id, key);
CREATE INDEX inbox_marks_unsent ON inbox_marks (updated_at) WHERE updated_at IS NULL;
ALTER TABLE owners ADD COLUMN invited INTEGER;
ALTER TABLE sync_meta ADD COLUMN pull_unfinished INTEGER NOT NULL DEFAULT 0;
UPDATE sync_meta SET pull_unfinished = 1 WHERE cursor IS NOT NULL;
`,
  },
  {
    version: 14,
    // Whether `repairFinishTimes` (workout/finish-time.ts) has run here.
    sql: `
ALTER TABLE sync_meta ADD COLUMN finish_times_repaired INTEGER NOT NULL DEFAULT 0;
`,
  },
];

export const SQLITE_SCHEMA_VERSION: number =
  SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1]?.version ?? 0;

export interface MigrateResult {
  fromVersion: number;
  toVersion: number;
}

/**
 * Sets connection pragmas and runs pending migrations in one transaction.
 * Safe to call on every app start.
 *
 * WAL with synchronous=NORMAL: a committed transaction survives an app crash
 * or kill. Power loss can drop the last few commits; that trade keeps a set
 * save to one WAL append with no fsync.
 */
export async function migrateSqliteSchema(
  db: SqlDatabase,
  migrations: readonly SqliteMigration[] = SQLITE_MIGRATIONS,
): Promise<MigrateResult> {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `Migrations must be numbered 1..n without gaps (got ${migration.version}, expected ${index + 1})`,
      );
    }
  });
  const latest = migrations.length;

  // foreign_keys is on so that any FOREIGN KEY a later migration adds is
  // enforced. v1 declares none on purpose; see the note on SQLITE_MIGRATIONS.
  // busy_timeout: a second connection waits for the lock instead of failing
  // at once with SQLITE_BUSY.
  await db.exec(
    "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
  );

  const readVersion = async () =>
    Number(
      (await db.get<{ user_version: number }>("PRAGMA user_version"))
        ?.user_version ?? 0,
    );

  // Read the version only while holding the write lock, so two connections
  // opening a fresh file at once don't both run v1.
  await db.exec("BEGIN IMMEDIATE");
  let fromVersion: number;
  try {
    fromVersion = await readVersion();
    if (fromVersion > latest) {
      throw new Error(
        `Local database schema v${fromVersion} is newer than this build (v${latest})`,
      );
    }
    for (const migration of migrations) {
      if (migration.version <= fromVersion) continue;
      await db.exec(migration.sql);
      await db.exec(`PRAGMA user_version = ${migration.version}`);
    }
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => undefined);
    throw error;
  }
  return { fromVersion, toVersion: Math.max(fromVersion, latest) };
}
