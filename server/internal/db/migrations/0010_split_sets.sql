-- Sets with a left and a right side. A set's existing weight_g, reps and
-- completed_at belong to the side logged first, which `side` names. The other_*
-- columns hold the other side.
-- Only adds nullable and defaulted columns, so the previous release keeps
-- working against this schema.

-- NULL is an even set. leftOnly and rightOnly have no other side.
ALTER TABLE sets
  ADD COLUMN side text CHECK (side IN ('left', 'right', 'leftOnly', 'rightOnly')),
  ADD COLUMN other_weight_g integer CHECK (other_weight_g BETWEEN -500000 AND 1000000),
  ADD COLUMN other_reps integer CHECK (other_reps BETWEEN 0 AND 1000),
  ADD COLUMN other_completed_at timestamptz;

-- The right side of planned sets, a list of RoutineRightSide. Not in
-- `exercises`, because an older app rewrites that whole.
ALTER TABLE routines
  ADD COLUMN right_sides jsonb NOT NULL DEFAULT '[]';
