-- Whether signing up with this code makes the new user and its creator
-- friends. True is what every code did before.
-- Only adds a defaulted column, so the previous release keeps working against
-- this schema. That release ignores the column and would befriend, so the
-- server stores a false row's code_hash in a form that release can't match
-- (see noFriendHash in accounts/secrets.go).
ALTER TABLE server_invites ADD COLUMN befriend boolean NOT NULL DEFAULT true;
