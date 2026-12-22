-- Per-side lifts: how many times a set's weight x reps counts toward volume.
-- Only adds a nullable and a defaulted column, so the previous release keeps
-- working against this schema.

-- NULL means "use the exercise's default".
ALTER TABLE exercise_entries
  ADD COLUMN sides integer CHECK (sides IN (1, 2));

ALTER TABLE custom_exercises
  ADD COLUMN sides integer NOT NULL DEFAULT 1 CHECK (sides IN (1, 2));
