package db

import (
	"cmp"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log/slog"
	"path"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var embedded embed.FS

// migrateLockID is the pg_advisory_lock key held while migrating, so two
// server processes starting at once don't both apply the same migration.
// The value is arbitrary; it only has to be unique within this database.
const migrateLockID int64 = 0x6c697465_6d696772 // "litemigr"

// Migration is one forward-only schema change.
type Migration struct {
	Version  int64
	Name     string
	SQL      string
	Checksum string
}

var fileRE = regexp.MustCompile(`^(\d+)_([a-z0-9_]+)\.sql$`)

// Migrations returns the migrations embedded in the binary, sorted by version.
func Migrations() ([]Migration, error) {
	return load(embedded, "migrations")
}

func load(fsys fs.FS, dir string) ([]Migration, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, err
	}
	var ms []Migration
	seen := map[int64]string{}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		m := fileRE.FindStringSubmatch(e.Name())
		if m == nil {
			return nil, fmt.Errorf("migration %q: name must look like 0001_description.sql", e.Name())
		}
		v, err := strconv.ParseInt(m[1], 10, 64)
		if err != nil || v <= 0 {
			return nil, fmt.Errorf("migration %q: version must be a positive integer", e.Name())
		}
		if prev, dup := seen[v]; dup {
			return nil, fmt.Errorf("migrations %q and %q share version %d", prev, e.Name(), v)
		}
		seen[v] = e.Name()
		body, err := fs.ReadFile(fsys, path.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(body)
		ms = append(ms, Migration{Version: v, Name: m[2], SQL: string(body), Checksum: hex.EncodeToString(sum[:])})
	}
	slices.SortFunc(ms, func(a, b Migration) int { return cmp.Compare(a.Version, b.Version) })
	return ms, nil
}

// Migrate applies the embedded migrations.
func Migrate(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) error {
	ms, err := Migrations()
	if err != nil {
		return err
	}
	return apply(ctx, pool, ms, log)
}

// apply runs every migration in ms that the database hasn't seen, in
// version order. Each one runs in its own transaction together with its
// schema_migrations row, so a failed migration leaves no trace and the next
// start retries it.
//
// It refuses to run when:
//   - an applied migration's file was edited after the fact,
//   - a new file is numbered below one the database already applied (it
//     would run against a schema it wasn't written for), or
//   - the database has an unknown migration numbered below this build's
//     newest one, which means the build and the database have diverged.
//
// If the database is simply ahead (every unknown migration is newer than
// anything this build has), it logs a warning and carries on. That keeps
// rolling back to the previous image possible, which is why migrations must
// stay compatible with the previous release (see migrations/README.md).
func apply(ctx context.Context, pool *pgxpool.Pool, ms []Migration, log *slog.Logger) error {
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("migrate: acquire connection: %w", err)
	}
	defer conn.Release()

	// A session-level lock, held on this one connection for the whole run.
	// It waits as long as another instance holds it, so say so first.
	log.Info("taking migration lock")
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", migrateLockID); err != nil {
		return fmt.Errorf("migrate: take advisory lock: %w", err)
	}
	defer func() {
		// Own timeout so the unlock still runs if ctx was cancelled but can't
		// hang. If it fails, closing the connection drops the lock.
		uctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := conn.Exec(uctx, "SELECT pg_advisory_unlock($1)", migrateLockID); err != nil {
			_ = conn.Conn().Close(uctx)
		}
	}()

	if _, err := conn.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version    bigint      PRIMARY KEY,
			name       text        NOT NULL,
			checksum   text        NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`); err != nil {
		return fmt.Errorf("migrate: create schema_migrations: %w", err)
	}

	rows, err := conn.Query(ctx, "SELECT version, name, checksum FROM schema_migrations ORDER BY version")
	if err != nil {
		return fmt.Errorf("migrate: read schema_migrations: %w", err)
	}
	type applied struct {
		version        int64
		name, checksum string
	}
	var done []applied // sorted by version
	var a applied
	_, err = pgx.ForEachRow(rows, []any{&a.version, &a.name, &a.checksum}, func() error {
		done = append(done, a)
		return nil
	})
	if err != nil {
		return fmt.Errorf("migrate: read schema_migrations: %w", err)
	}

	known := map[int64]Migration{}
	var maxKnown int64
	for _, m := range ms {
		known[m.Version] = m
		maxKnown = max(maxKnown, m.Version)
	}
	isApplied := map[int64]bool{}
	var maxApplied int64
	var ahead []string
	for _, d := range done {
		isApplied[d.version] = true
		maxApplied = max(maxApplied, d.version)
		m, ok := known[d.version]
		switch {
		case ok && m.Checksum != d.checksum:
			return fmt.Errorf("migrate: %04d_%s.sql was changed after it was applied; add a new migration instead of editing an old one", m.Version, m.Name)
		case !ok && d.version < maxKnown:
			return fmt.Errorf("migrate: database has migration %04d_%s, which this build doesn't include, below this build's newest (%04d); the build and the database have diverged", d.version, d.name, maxKnown)
		case !ok:
			ahead = append(ahead, fmt.Sprintf("%04d_%s", d.version, d.name))
		}
	}
	for _, m := range ms {
		if !isApplied[m.Version] && m.Version < maxApplied {
			return fmt.Errorf("migrate: %04d_%s.sql is numbered below %04d, which is already applied; renumber it above %04d", m.Version, m.Name, maxApplied, maxApplied)
		}
	}
	if len(ahead) > 0 {
		log.Warn("database schema is newer than this build; running anyway. Fine after rolling back one release, otherwise upgrade the server",
			"unknown_migrations", ahead)
	}

	n := 0
	for _, m := range ms {
		if isApplied[m.Version] {
			continue
		}
		err := pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
			// No arguments, so pgx uses the simple protocol and a file may
			// hold several statements.
			if _, err := tx.Exec(ctx, m.SQL); err != nil {
				return err
			}
			_, err := tx.Exec(ctx,
				"INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
				m.Version, m.Name, m.Checksum)
			return err
		})
		if err != nil {
			return fmt.Errorf("migrate: apply %04d_%s.sql: %w", m.Version, m.Name, err)
		}
		log.Info("applied migration", "version", m.Version, "name", m.Name)
		n++
	}
	log.Info("migrations up to date", "applied", n, "total", len(ms))
	return nil
}
