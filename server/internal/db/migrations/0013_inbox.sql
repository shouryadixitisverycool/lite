-- How far a user has read their notifications. One row for the whole list and
-- one for each row they opened or swiped away: the ID is made from the owner
-- and the key. Rows are never deleted. Only its owner may read it: no query for
-- a friend touches this table. The notifications themselves aren't stored. The
-- app works them out from workouts, reactions and comments.
-- Only adds a table and a defaulted column, so the previous release keeps
-- working against this schema.
CREATE TABLE inbox_marks (
  id         uuid PRIMARY KEY,
  owner_id   uuid NOT NULL REFERENCES users (id),
  rev        bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  key        text NOT NULL,
  seen_at    timestamptz,
  cleared_at timestamptz,
  UNIQUE (owner_id, key)
);
CREATE INDEX inbox_marks_owner_rev ON inbox_marks (owner_id, rev);

-- True on the row of the user whose invite the other one accepted, so the app
-- can tell them. False for friendships from before this migration, and for
-- those a rolled back server makes.
ALTER TABLE friendships ADD COLUMN invited boolean NOT NULL DEFAULT false;
