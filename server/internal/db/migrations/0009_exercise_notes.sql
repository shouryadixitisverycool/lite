-- The lasting note a user keeps on an exercise. One row per user and exercise:
-- the ID is made from both. Clearing it sets text to NULL, so rows are never
-- deleted. Only its owner may read it: no query for a friend touches this table.
-- exercise_id has no foreign key, because built-in exercises aren't in the
-- database.
-- Only adds a table, so the previous release keeps working against this schema.
CREATE TABLE exercise_notes (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES users (id),
  rev         bigint NOT NULL,
  updated_at  timestamptz NOT NULL,
  exercise_id uuid NOT NULL,
  text        text,
  UNIQUE (owner_id, exercise_id)
);
CREATE INDEX exercise_notes_owner_rev ON exercise_notes (owner_id, rev);
