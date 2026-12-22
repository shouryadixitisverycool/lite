-- Workout reactions, comments and private workouts. See docs/sync/social.md.
-- Only adds tables, indexes and nullable or defaulted columns, so the previous
-- release keeps working against this schema. It doesn't know workouts.private,
-- so rolling back to it shows private workouts to friends.

-- Counts pushes that changed something friends can see. A friend's pull uses
-- it where the owner's own pull uses rev. Starting at rev keeps the cursors
-- phones already hold valid.
ALTER TABLE sync_state ADD COLUMN friend_rev bigint NOT NULL DEFAULT 1;
UPDATE sync_state SET friend_rev = GREATEST(rev, 1);

-- friend_rev is the workout's place in the stream friends read. NULL means no
-- friend was ever able to see it.
ALTER TABLE workouts
  ADD COLUMN private    boolean NOT NULL DEFAULT false,
  ADD COLUMN friend_rev bigint;
UPDATE workouts SET friend_rev = rev;
CREATE INDEX workouts_owner_friend_rev ON workouts (owner_id, friend_rev);

-- Stamped by edits to an exercise that a visible workout uses.
ALTER TABLE custom_exercises ADD COLUMN friend_rev bigint;
UPDATE custom_exercises SET friend_rev = rev;
CREATE INDEX custom_exercises_owner_friend_rev ON custom_exercises (owner_id, friend_rev);
CREATE INDEX exercise_entries_owner_exercise ON exercise_entries (owner_id, exercise_id);

-- The friend's friend_rev when the friendship began. NULL for friendships from
-- before this migration.
ALTER TABLE friendships ADD COLUMN since_rev bigint;

ALTER TABLE reactions ADD COLUMN emoji text NOT NULL DEFAULT '👏';
CREATE INDEX reactions_workout ON reactions (workout_id);

-- Reactions to a whole workout. Not in reactions, because the previous release
-- can't read a row there without a set_id.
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
  owner_id        uuid NOT NULL REFERENCES users (id),
  target_owner_id uuid NOT NULL REFERENCES users (id),
  workout_id      uuid NOT NULL REFERENCES workouts (id),
  text            text NOT NULL,  -- blanked on delete
  deleted         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL
);
CREATE INDEX comments_workout_owner ON comments (workout_id, owner_id);
CREATE INDEX comments_owner_target ON comments (owner_id, target_owner_id);
