-- The weekdays a routine is planned for, as ISO numbers: 1 is Monday, 7 is
-- Sunday. Empty means unscheduled, which is what existing routines stay.
-- Only adds a defaulted column, so the previous release keeps working against
-- this schema. The server rejects duplicates, which a CHECK can't do without a
-- function.
ALTER TABLE routines
  ADD COLUMN weekdays integer[] NOT NULL DEFAULT '{}'
  CHECK (weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7] AND cardinality(weekdays) <= 7);
