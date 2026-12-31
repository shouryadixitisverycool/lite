-- The kinds of alert the app on this device can show. The app sends them with
-- its token. NULL is an app from before it did, which knows the first five.
-- Only adds a nullable column, so the previous release keeps working.
ALTER TABLE push_tokens ADD COLUMN kinds text[];
