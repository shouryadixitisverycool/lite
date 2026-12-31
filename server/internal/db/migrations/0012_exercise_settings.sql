-- How a user does an exercise: both sides together, one after the other, and
-- so on. One row per user and exercise: the ID is made from both. Rows are
-- never deleted. Only its owner may read it: no query for a friend touches this
-- table. Friends get what they need from the workout itself.
-- exercise_id has no foreign key, because built-in exercises aren't in the
-- database.
-- Only adds a table, so the previous release keeps working against this schema.
CREATE TABLE exercise_settings (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,
  updated_at  timestamptz NOT NULL,
  exercise_id uuid NOT NULL,
  done_as     text NOT NULL CHECK (done_as IN ('once', 'each', 'leftRight', 'left', 'right')),
  UNIQUE (owner_id, exercise_id)
);
CREATE INDEX exercise_settings_owner_rev ON exercise_settings (owner_id, rev);
