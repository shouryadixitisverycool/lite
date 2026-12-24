-- Whether the user's new workouts start as "Only me". False is Friends, which
-- is what everyone had before. Only its owner may read it: no query for a
-- friend selects it.
-- Only adds a defaulted column, so the previous release keeps working against
-- this schema.
ALTER TABLE profiles ADD COLUMN private_by_default boolean NOT NULL DEFAULT false;
