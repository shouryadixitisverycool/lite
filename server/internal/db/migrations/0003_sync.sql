-- Sync protocol tables, friend social tables, and initial backfill.
-- Only adds tables, so the previous release keeps working against this schema.

-- Single row identifying this database instance. Regenerate epoch on restore
-- from a backup so clients whose cursors predate the restore get reset: true.
CREATE TABLE server_meta (
  id    integer PRIMARY KEY CHECK (id = 1),
  epoch uuid NOT NULL
);
INSERT INTO server_meta (id, epoch) VALUES (1, gen_random_uuid());

-- One monotonic counter per user. Every push transaction locks this row and
-- takes the next value.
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
  rev         bigint NOT NULL,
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

CREATE TABLE custom_exercises (
  id                uuid PRIMARY KEY,
  owner_id          uuid NOT NULL REFERENCES users (id),
  rev               bigint NOT NULL,
  deleted           boolean NOT NULL DEFAULT false,
  updated_at        timestamptz NOT NULL,
  name              text NOT NULL,
  kind              text NOT NULL CHECK (kind IN (
                      'weightReps',
                      'repsOnly',
                      'weightedBodyweight',
                      'assistedBodyweight',
                      'duration',
                      'weightDuration',
                      'distanceDuration'
                    )),
  equipment         text,
  primary_muscles   text[] NOT NULL DEFAULT '{}',
  secondary_muscles text[] NOT NULL DEFAULT '{}',
  archived          boolean NOT NULL DEFAULT false
);
CREATE INDEX custom_exercises_owner_rev ON custom_exercises (owner_id, rev);

CREATE TABLE routines (
  id         uuid PRIMARY KEY,
  owner_id   uuid NOT NULL REFERENCES users (id),
  rev        bigint NOT NULL,
  deleted    boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL,
  name       text NOT NULL,
  folder_id  uuid,
  position   integer NOT NULL,
  notes      text,
  exercises  jsonb NOT NULL
);
CREATE INDEX routines_owner_rev ON routines (owner_id, rev);

CREATE TABLE routine_folders (
  id         uuid PRIMARY KEY,
  owner_id   uuid NOT NULL REFERENCES users (id),
  rev        bigint NOT NULL,
  deleted    boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL,
  name       text NOT NULL,
  position   integer NOT NULL
);
CREATE INDEX routine_folders_owner_rev ON routine_folders (owner_id, rev);

CREATE TABLE body_weights (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,
  deleted     boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL,
  measured_at timestamptz NOT NULL,
  weight_g    integer NOT NULL
);
CREATE INDEX body_weights_owner_rev ON body_weights (owner_id, rev);

CREATE TABLE reactions (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL REFERENCES users (id),
  target_owner_id uuid NOT NULL REFERENCES users (id),
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  set_id          uuid NOT NULL REFERENCES sets (id),
  removed         boolean NOT NULL DEFAULT false,
  rev             bigint NOT NULL,
  updated_at      timestamptz NOT NULL
);
CREATE INDEX reactions_owner_rev ON reactions (owner_id, rev);
CREATE INDEX reactions_owner_target_rev ON reactions (owner_id, target_owner_id, rev);

-- Two rows per friendship, one in each direction.
CREATE TABLE friendships (
  user_id    uuid NOT NULL REFERENCES users (id),
  friend_id  uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE invites (
  token_hash  bytea PRIMARY KEY,
  inviter_id  uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  accepted_by uuid REFERENCES users (id),
  accepted_at timestamptz
);

-- Operation results, for idempotent push retries.
CREATE TABLE applied_ops (
  user_id        uuid NOT NULL,
  op_id          uuid NOT NULL,
  status         text NOT NULL CHECK (status IN ('applied', 'rejected')),
  code           text,
  deleted_entity text,
  deleted_id     uuid,
  message        text,
  rev            bigint,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX applied_ops_created ON applied_ops (created_at);

-- Backfill any accounts created before this migration so first sync sees their
-- profile right away.
INSERT INTO sync_state (user_id, rev)
SELECT id, 1 FROM users
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO profiles (user_id, display_name, weight_unit, rev, updated_at)
SELECT id, username, 'kg', 1, created_at FROM users
ON CONFLICT (user_id) DO NOTHING;

-- Keep one-release rollback safe: if the previous accounts-only binary inserts
-- into users while rolled back, bootstrap sync_state and profiles automatically.
CREATE OR REPLACE FUNCTION bootstrap_user_sync_state() RETURNS trigger AS $$
BEGIN
  INSERT INTO sync_state (user_id, rev)
  VALUES (NEW.id, 1)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO profiles (user_id, display_name, weight_unit, rev, updated_at)
  VALUES (NEW.id, NEW.username, 'kg', 1, NEW.created_at)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_bootstrap_sync_state
AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION bootstrap_user_sync_state();
