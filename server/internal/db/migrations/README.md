# Migrations

The server embeds every `*.sql` file here and applies new ones at startup. See `../migrate.go`.

- Name files `NNNN_description.sql`, using lowercase letters, digits and underscores.
- Number a new file above every existing one. The server refuses a file numbered below one that's already applied.
- Never edit a migration after it's merged. The server stores a SHA-256 of each applied file and refuses to start if one changes. `.gitattributes` forces LF line endings so the hash is the same on every OS.
- Each file runs in one transaction. Don't write `BEGIN` or `COMMIT`, and don't use statements that can't run inside a transaction, such as `CREATE INDEX CONCURRENTLY`.
- Keep the previous release working against the new schema. Add tables and nullable or defaulted columns. Drop or rename only in a later release, once no running release uses the old shape. An older server starts against a newer database with a warning, so rolling back one image is only safe if this rule holds.
