package db

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestEmbeddedMigrationsLoad(t *testing.T) {
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) == 0 || ms[0].Version != 1 || ms[0].Name != "init" {
		t.Fatalf("unexpected embedded migrations: %+v", ms)
	}
}

func TestLoad(t *testing.T) {
	ms, err := load(fstest.MapFS{
		"m/0010_ten.sql": {Data: []byte("SELECT 10")},
		"m/0002_two.sql": {Data: []byte("SELECT 2")},
	}, "m")
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 2 || ms[0].Version != 2 || ms[1].Version != 10 || ms[1].Name != "ten" {
		t.Fatalf("not sorted by version: %+v", ms)
	}
	if ms[0].Checksum == ms[1].Checksum || len(ms[0].Checksum) != 64 {
		t.Fatalf("bad checksums: %+v", ms)
	}
}

func TestLoadRejects(t *testing.T) {
	tests := map[string]fstest.MapFS{
		"bad name":     {"m/init.sql": {}},
		"uppercase":    {"m/0001_Init.sql": {}},
		"zero version": {"m/0000_zero.sql": {}},
		"duplicate":    {"m/0001_a.sql": {}, "m/1_b.sql": {}},
	}
	for name, fsys := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := load(fsys, "m"); err == nil {
				t.Fatal("want error")
			}
		})
	}
}

// --- Integration tests below need LITE_TEST_DATABASE_URL. ---

func newPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := dbtest.NewDatabase(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool, err := Open(ctx, url, quiet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func mustLoad(t *testing.T, files map[string]string) []Migration {
	t.Helper()
	fsys := fstest.MapFS{}
	for name, body := range files {
		fsys["m/"+name] = &fstest.MapFile{Data: []byte(body)}
	}
	ms, err := load(fsys, "m")
	if err != nil {
		t.Fatal(err)
	}
	return ms
}

func versions(t *testing.T, pool *pgxpool.Pool) []int64 {
	t.Helper()
	rows, err := pool.Query(context.Background(), "SELECT version FROM schema_migrations ORDER BY version")
	if err != nil {
		t.Fatal(err)
	}
	var out []int64
	for rows.Next() {
		var v int64
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestMigrateEmbedded(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	if err := Migrate(ctx, pool, quiet); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, pool, quiet); err != nil {
		t.Fatalf("second run should be a no-op: %v", err)
	}
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	want := make([]int64, len(ms))
	for i, m := range ms {
		want[i] = m.Version
	}
	if got := versions(t, pool); !slices.Equal(got, want) {
		t.Fatalf("schema_migrations = %v, want %v", got, want)
	}
}

func TestMigrateMultiStatementAndOrder(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms := mustLoad(t, map[string]string{
		"0001_a.sql": "CREATE TABLE a (id int); INSERT INTO a VALUES (1);",
		"0002_b.sql": "ALTER TABLE a ADD COLUMN b text; UPDATE a SET b = 'x';",
	})
	if err := apply(ctx, pool, ms, quiet); err != nil {
		t.Fatal(err)
	}
	var b string
	if err := pool.QueryRow(ctx, "SELECT b FROM a").Scan(&b); err != nil || b != "x" {
		t.Fatalf("b = %q, err = %v", b, err)
	}
}

func TestMigrateFailureRollsBack(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms := mustLoad(t, map[string]string{
		"0001_ok.sql":  "CREATE TABLE ok (id int);",
		"0002_bad.sql": "CREATE TABLE half (id int); SELECT * FROM does_not_exist;",
	})
	err := apply(ctx, pool, ms, quiet)
	if err == nil || !strings.Contains(err.Error(), "0002_bad.sql") {
		t.Fatalf("want error naming 0002_bad.sql, got %v", err)
	}
	if got := versions(t, pool); len(got) != 1 || got[0] != 1 {
		t.Fatalf("schema_migrations = %v, want [1]", got)
	}
	var exists bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('half') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("failed migration left table behind (exists=%v, err=%v)", exists, err)
	}
}

func TestMigrateRejectsEditedMigration(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	if err := apply(ctx, pool, mustLoad(t, map[string]string{"0001_a.sql": "CREATE TABLE a (id int);"}), quiet); err != nil {
		t.Fatal(err)
	}
	err := apply(ctx, pool, mustLoad(t, map[string]string{"0001_a.sql": "CREATE TABLE a (id bigint);"}), quiet)
	if err == nil || !strings.Contains(err.Error(), "changed after it was applied") {
		t.Fatalf("want checksum error, got %v", err)
	}
}

func TestMigrateDatabaseAhead(t *testing.T) {
	// Rolling back one release: the database has a newer migration than the
	// binary. Start anyway, with a warning.
	pool := newPool(t)
	ctx := context.Background()
	if err := apply(ctx, pool, mustLoad(t, map[string]string{
		"0001_a.sql": "SELECT 1;",
		"0002_b.sql": "SELECT 2;",
	}), quiet); err != nil {
		t.Fatal(err)
	}
	var logs strings.Builder
	log := slog.New(slog.NewTextHandler(&logs, nil))
	if err := apply(ctx, pool, mustLoad(t, map[string]string{"0001_a.sql": "SELECT 1;"}), log); err != nil {
		t.Fatalf("older build should start against a newer database: %v", err)
	}
	if !strings.Contains(logs.String(), "0002_b") || !strings.Contains(logs.String(), "level=WARN") {
		t.Fatalf("want a warning naming 0002_b, got %s", logs.String())
	}
}

func TestMigrateRejectsDiverged(t *testing.T) {
	// The database has 0002 and this build has 0001 and 0003 but no 0002.
	pool := newPool(t)
	ctx := context.Background()
	if err := apply(ctx, pool, mustLoad(t, map[string]string{
		"0001_a.sql": "SELECT 1;",
		"0002_b.sql": "SELECT 2;",
	}), quiet); err != nil {
		t.Fatal(err)
	}
	err := apply(ctx, pool, mustLoad(t, map[string]string{
		"0001_a.sql": "SELECT 1;",
		"0003_c.sql": "SELECT 3;",
	}), quiet)
	if err == nil || !strings.Contains(err.Error(), "diverged") {
		t.Fatalf("want diverged error, got %v", err)
	}
}

func TestMigrateRejectsOutOfOrder(t *testing.T) {
	// 0003 is applied; a new 0002 shows up later (e.g. from a long-lived branch).
	pool := newPool(t)
	ctx := context.Background()
	if err := apply(ctx, pool, mustLoad(t, map[string]string{
		"0001_a.sql": "SELECT 1;",
		"0003_c.sql": "SELECT 3;",
	}), quiet); err != nil {
		t.Fatal(err)
	}
	err := apply(ctx, pool, mustLoad(t, map[string]string{
		"0001_a.sql": "SELECT 1;",
		"0002_b.sql": "CREATE TABLE should_not_exist (id int);",
		"0003_c.sql": "SELECT 3;",
	}), quiet)
	if err == nil || !strings.Contains(err.Error(), "renumber it above 0003") {
		t.Fatalf("want out-of-order error, got %v", err)
	}
	if got := versions(t, pool); len(got) != 2 {
		t.Fatalf("schema_migrations = %v, want [1 3]", got)
	}
}

func TestMigrateConcurrent(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	// Without the advisory lock, racing runners would both try the INSERT
	// into schema_migrations and one would fail on the primary key, or both
	// would run the CREATE TABLE.
	ms := mustLoad(t, map[string]string{
		"0001_a.sql": "CREATE TABLE a (id int); SELECT pg_sleep(0.2);",
		"0002_b.sql": "CREATE TABLE b (id int);",
	})
	const n = 5
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := range n {
		wg.Go(func() { errs[i] = apply(ctx, pool, ms, quiet) })
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("runner %d: %v", i, err)
		}
	}
	if got := versions(t, pool); len(got) != 2 {
		t.Fatalf("schema_migrations = %v, want [1 2]", got)
	}
}
