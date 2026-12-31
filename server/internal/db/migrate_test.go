package db

import (
	"context"
	"fmt"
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
	t.Parallel()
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

// TestMigration0004KeepsOldRowsAndWrites upgrades a database that has rows,
// then writes to it like the previous release, which doesn't know `sides`.
func TestMigration0004KeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	if err := apply(ctx, pool, ms[:3], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const user, workout = "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, user)
	exec(`INSERT INTO workouts (id, owner_id, rev, updated_at, title, started_at) VALUES ($1, $2, 1, now(), 'Arms', now())`, workout, user)
	oldWrites := func() {
		t.Helper()
		exec(`INSERT INTO exercise_entries (id, owner_id, workout_id, deleted, updated_at, exercise_id, position, superset_group, rest_seconds, notes)
			VALUES (gen_random_uuid(), $1, $2, false, now(), gen_random_uuid(), 0, NULL, 90, NULL)`, user, workout)
		exec(`INSERT INTO custom_exercises (id, owner_id, rev, deleted, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived)
			VALUES (gen_random_uuid(), $1, 1, false, now(), 'Curl', 'weightReps', NULL, '{}', '{}', false)`, user)
	}

	oldWrites()
	if err := apply(ctx, pool, ms[:5], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	oldWrites()

	var entries, customs int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM exercise_entries WHERE sides IS NULL),
		(SELECT count(*) FROM custom_exercises WHERE sides = 1)`).Scan(&entries, &customs); err != nil {
		t.Fatal(err)
	}
	if entries != 2 || customs != 2 {
		t.Fatalf("rows with default sides: %d entries, %d custom exercises, want 2 and 2", entries, customs)
	}
}

// TestMigrationRoutineWeekdaysKeepsOldRowsAndWrites upgrades a database that
// has routines, then writes like the previous release, which doesn't know
// `weekdays`.
func TestMigrationRoutineWeekdaysKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "routine_weekdays" })
	if at < 0 {
		t.Fatal("no routine_weekdays migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const user, routine = "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
	insert := `INSERT INTO routines (id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises)
		VALUES ($1, $2, 1, false, now(), 'Push', NULL, 0, NULL, '[]')`
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, user)
	exec(insert, routine, user)
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	exec(insert, "00000000-0000-7000-8000-000000000003", user)

	var unscheduled int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM routines WHERE weekdays = '{}'`).Scan(&unscheduled); err != nil {
		t.Fatal(err)
	}
	if unscheduled != 2 {
		t.Fatalf("%d unscheduled routines, want 2", unscheduled)
	}

	// The previous release's edit leaves days alone.
	exec(`UPDATE routines SET weekdays = '{1,4}' WHERE id = $1`, routine)
	exec(`UPDATE routines SET name = 'Push A', rev = 2 WHERE id = $1`, routine)
	var days []int32
	if err := pool.QueryRow(ctx, `SELECT weekdays FROM routines WHERE id = $1`, routine).Scan(&days); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(days, []int32{1, 4}) {
		t.Fatalf("days after an old edit = %v, want [1 4]", days)
	}

	for _, bad := range []string{"{0}", "{8}", "{NULL}", "{1,1,1,1,1,1,1,1}"} {
		if _, err := pool.Exec(ctx, `UPDATE routines SET weekdays = $2::text::integer[] WHERE id = $1`, routine, bad); err == nil {
			t.Errorf("weekdays %s passed the CHECK", bad)
		}
	}
}

func TestMigrationPrivateByDefaultKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "private_by_default" })
	if at < 0 {
		t.Fatal("no private_by_default migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const sam, alex = "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
	addUser := func(id, name string) {
		t.Helper()
		exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, $2, 'hash')`, id, name)
		// A trigger made the profile.
		exec(`UPDATE profiles SET weight_unit = 'lb' WHERE user_id = $1`, id)
	}
	addUser(sam, "sam")
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	// The previous release still registers people.
	addUser(alex, "alex")

	var friends int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM profiles WHERE NOT private_by_default AND weight_unit = 'lb'`).Scan(&friends); err != nil {
		t.Fatal(err)
	}
	if friends != 2 {
		t.Fatalf("%d profiles start on friends, want 2", friends)
	}

	// Its edits leave the setting alone.
	exec(`UPDATE profiles SET private_by_default = true WHERE user_id = $1`, sam)
	exec(`UPDATE profiles SET weight_unit = 'kg', rev = 2 WHERE user_id = $1`, sam)
	var private bool
	if err := pool.QueryRow(ctx, `SELECT private_by_default FROM profiles WHERE user_id = $1`, sam).Scan(&private); err != nil {
		t.Fatal(err)
	}
	if !private {
		t.Fatal("an old edit turned the setting off")
	}
}

func TestMigrationExerciseNotesKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "exercise_notes" })
	if at < 0 {
		t.Fatal("no exercise_notes migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const (
		sam     = "00000000-0000-7000-8000-000000000001"
		workout = "00000000-0000-7000-8000-000000000002"
		press   = "00000000-0000-7000-8000-000000000003"
	)
	addEntry := func(id, note string) {
		t.Helper()
		exec(`INSERT INTO exercise_entries (id, owner_id, workout_id, updated_at, exercise_id, position, notes)
		      VALUES ($1, $2, $3, now(), $4, 0, $5)`, id, sam, workout, press, note)
	}
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, sam)
	exec(`INSERT INTO workouts (id, owner_id, rev, updated_at, title, started_at, source) VALUES ($1, $2, 2, now(), 'Push', now(), 'app')`, workout, sam)
	addEntry("00000000-0000-7000-8000-000000000004", "Felt heavy")
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	// The previous release still writes the workout's own notes, and neither
	// they nor the old ones turn into lasting ones.
	addEntry("00000000-0000-7000-8000-000000000005", "Light day")
	var entries, lasting int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM exercise_entries WHERE notes IN ('Felt heavy', 'Light day')), (SELECT count(*) FROM exercise_notes)`).Scan(&entries, &lasting); err != nil {
		t.Fatal(err)
	}
	if entries != 2 || lasting != 0 {
		t.Fatalf("%d workout notes and %d lasting ones, want 2 and 0", entries, lasting)
	}

	// One note per user and exercise.
	add := `INSERT INTO exercise_notes (id, owner_id, rev, updated_at, exercise_id, text) VALUES ($1, $2, 3, now(), $3, 'Seat 4')`
	exec(add, "00000000-0000-7000-8000-000000000006", sam, press)
	if _, err := pool.Exec(ctx, add, "00000000-0000-7000-8000-000000000007", sam, press); err == nil {
		t.Fatal("a second note on the same exercise was stored")
	}
}

func TestMigrationExerciseSettingsKeepsOldRows(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "exercise_settings" })
	if at < 0 {
		t.Fatal("no exercise_settings migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	const (
		sam     = "00000000-0000-7000-8000-000000000001"
		workout = "00000000-0000-7000-8000-000000000002"
		press   = "00000000-0000-7000-8000-000000000003"
	)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, sam)
	exec(`INSERT INTO workouts (id, owner_id, rev, updated_at, title, started_at, source) VALUES ($1, $2, 2, now(), 'Push', now(), 'app')`, workout, sam)
	exec(`INSERT INTO exercise_entries (id, owner_id, workout_id, updated_at, exercise_id, position, sides)
	      VALUES ('00000000-0000-7000-8000-000000000004', $1, $2, now(), $3, 0, 2)`, sam, workout, press)
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	// What past workouts count stays on them, and nobody gets a setting they didn't choose.
	var sides, settings int
	if err := pool.QueryRow(ctx, `SELECT (SELECT sides FROM exercise_entries), (SELECT count(*) FROM exercise_settings)`).Scan(&sides, &settings); err != nil {
		t.Fatal(err)
	}
	if sides != 2 || settings != 0 {
		t.Fatalf("sides %d and %d settings, want 2 and 0", sides, settings)
	}

	// One known setting per user and exercise.
	add := `INSERT INTO exercise_settings (id, owner_id, rev, updated_at, exercise_id, done_as) VALUES ($1, $2, 3, now(), $3, $4)`
	if _, err := pool.Exec(ctx, add, "00000000-0000-7000-8000-000000000005", sam, press, "both"); err == nil {
		t.Fatal("an unknown value was stored")
	}
	exec(add, "00000000-0000-7000-8000-000000000006", sam, press, "left")
	if _, err := pool.Exec(ctx, add, "00000000-0000-7000-8000-000000000007", sam, press, "once"); err == nil {
		t.Fatal("a second setting on the same exercise was stored")
	}
}

func TestMigrationInboxKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "inbox" })
	if at < 0 {
		t.Fatal("no inbox migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	id := func(n int) string { return fmt.Sprintf("00000000-0000-7000-8000-%012d", n) }
	for n, name := range []string{"sam", "ria", "dan"} {
		exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, $2, 'hash')`, id(n), name)
	}
	befriend := `INSERT INTO friendships (user_id, friend_id, created_at) VALUES ($1, $2, now()), ($2, $1, now())`
	exec(befriend, id(0), id(1))
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	// Nobody hears now about an invite accepted long ago, and the previous
	// release can still add a friendship.
	exec(befriend, id(0), id(2))
	var rows, invited int
	if err := pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE invited) FROM friendships`).Scan(&rows, &invited); err != nil {
		t.Fatal(err)
	}
	if rows != 4 || invited != 0 {
		t.Fatalf("%d friendships with %d invited, want 4 and 0", rows, invited)
	}

	// One mark per user and key.
	add := `INSERT INTO inbox_marks (id, owner_id, rev, updated_at, key, seen_at) VALUES ($1, $2, 3, now(), 'all', now())`
	exec(add, id(10), id(0))
	exec(add, id(11), id(1))
	if _, err := pool.Exec(ctx, add, id(12), id(0)); err == nil {
		t.Fatal("a second mark with the same key was stored")
	}
}

func TestMigrationPushKindsKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "push_kinds" })
	if at < 0 {
		t.Fatal("no push_kinds migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	id := func(n int) string { return fmt.Sprintf("00000000-0000-7000-8000-%012d", n) }
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, id(0))
	for n := 1; n <= 2; n++ {
		exec(`INSERT INTO devices (id, user_id, token_hash, name, platform) VALUES ($1, $2, $3, 'Phone', 'android')`, id(n), id(0), []byte{byte(n)})
	}
	// What the previous release runs.
	register := `INSERT INTO push_tokens (device_id, token) VALUES ($1, $2)
		ON CONFLICT (device_id) DO UPDATE SET token = EXCLUDED.token, updated_at = now()`
	exec(register, id(1), "one")
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	exec(register, id(1), "one again")
	exec(register, id(2), "two")
	var rows, unsaid int
	if err := pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE kinds IS NULL) FROM push_tokens`).Scan(&rows, &unsaid); err != nil {
		t.Fatal(err)
	}
	if rows != 2 || unsaid != 2 {
		t.Fatalf("%d tokens, %d without kinds, want 2 and 2", rows, unsaid)
	}
}

// TestMigrationSplitSetsKeepsOldRowsAndWrites upgrades a database that has a
// set and a routine, then writes like the previous release, which doesn't know
// the new columns.
func TestMigrationSplitSetsKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "split_sets" })
	if at < 0 {
		t.Fatal("no split_sets migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	id := func(n int) string { return fmt.Sprintf("00000000-0000-7000-8000-%012d", n) }
	insertSet := `INSERT INTO sets (id, owner_id, workout_id, entry_id, deleted, updated_at, position, type, weight_g, reps, completed_at, pr_kinds)
		VALUES ($1, $2, $3, $4, false, now(), 0, 'normal', 20000, 8, now(), '{}')`
	insertRoutine := `INSERT INTO routines (id, owner_id, rev, deleted, updated_at, name, position, exercises)
		VALUES ($1, $2, 1, false, now(), 'Arms', 0, '[]')`
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash')`, id(1))
	exec(`INSERT INTO workouts (id, owner_id, rev, friend_rev, deleted, updated_at, title, started_at) VALUES ($1, $2, 1, 1, false, now(), 'Arms', now())`, id(2), id(1))
	exec(`INSERT INTO exercise_entries (id, owner_id, workout_id, deleted, updated_at, exercise_id, position) VALUES ($1, $2, $3, false, now(), $4, 0)`, id(3), id(1), id(2), id(9))
	exec(insertSet, id(4), id(1), id(2), id(3))
	exec(insertRoutine, id(5), id(1))
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	exec(insertSet, id(6), id(1), id(2), id(3))
	exec(insertRoutine, id(7), id(1))

	var even, plain int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM sets WHERE side IS NULL AND other_weight_g IS NULL AND other_reps IS NULL AND other_completed_at IS NULL),
		(SELECT count(*) FROM routines WHERE right_sides = '[]')`).Scan(&even, &plain); err != nil {
		t.Fatal(err)
	}
	if even != 2 || plain != 2 {
		t.Fatalf("%d even sets and %d plain routines, want 2 and 2", even, plain)
	}
	for _, bad := range []string{"side = 'both'", "other_reps = -1", "other_weight_g = 1000001"} {
		if _, err := pool.Exec(ctx, "UPDATE sets SET "+bad); err == nil {
			t.Errorf("%s passed the CHECK", bad)
		}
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

// TestMigration0006KeepsOldRowsAndWrites upgrades a database that has rows,
// then writes to it like the previous release, which knows none of the new
// columns.
func TestMigration0006KeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	if err := apply(ctx, pool, ms[:5], quiet); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const (
		sam, ria     = "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
		workout, set = "00000000-0000-7000-8000-000000000003", "00000000-0000-7000-8000-000000000004"
		entry        = "00000000-0000-7000-8000-000000000005"
	)
	exec(`INSERT INTO users (id, username, password_hash) VALUES ($1, 'sam', 'hash'), ($2, 'ria', 'hash')`, sam, ria)
	exec(`UPDATE sync_state SET rev = 7 WHERE user_id = $1`, sam)
	exec(`INSERT INTO workouts (id, owner_id, rev, updated_at, title, started_at) VALUES ($1, $2, 6, now(), 'Push', now())`, workout, sam)
	exec(`INSERT INTO exercise_entries (id, owner_id, workout_id, updated_at, exercise_id, position) VALUES ($1, $2, $3, now(), gen_random_uuid(), 0)`, entry, sam, workout)
	exec(`INSERT INTO sets (id, owner_id, workout_id, entry_id, updated_at, position) VALUES ($1, $2, $3, $4, now(), 0)`, set, sam, workout, entry)
	oldWrites := func() {
		t.Helper()
		exec(`DELETE FROM friendships`)
		exec(`INSERT INTO friendships (user_id, friend_id, created_at) VALUES ($1, $2, now()), ($2, $1, now())`, sam, ria)
		exec(`INSERT INTO reactions (id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at)
			VALUES (gen_random_uuid(), $1, $2, $3, $4, false, 1, now())`, ria, sam, workout, set)
		exec(`INSERT INTO custom_exercises (id, owner_id, rev, deleted, updated_at, name, kind)
			VALUES (gen_random_uuid(), $1, 1, false, now(), 'Sled', 'weightReps')`, sam)
	}
	oldWrites()
	if err := Migrate(ctx, pool, quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	oldWrites()

	var friendRev, workoutFriendRev int64
	var private bool
	var claps int
	if err := pool.QueryRow(ctx, `SELECT s.friend_rev, w.friend_rev, w.private,
		(SELECT count(*) FROM reactions WHERE emoji = '👏')
		FROM workouts w JOIN sync_state s ON s.user_id = w.owner_id WHERE w.id = $1`, workout).
		Scan(&friendRev, &workoutFriendRev, &private, &claps); err != nil {
		t.Fatal(err)
	}
	if friendRev != 7 || workoutFriendRev != 6 || private || claps != 2 {
		t.Fatalf("friend_rev %d, workout friend_rev %d, private %v, claps %d; want 7, 6, false, 2", friendRev, workoutFriendRev, private, claps)
	}
}

func TestMigrationInviteBefriendKeepsOldRowsAndWrites(t *testing.T) {
	pool := newPool(t)
	ctx := context.Background()
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	at := slices.IndexFunc(ms, func(m Migration) bool { return m.Name == "invite_befriend" })
	if at < 0 {
		t.Fatal("no invite_befriend migration")
	}
	if err := apply(ctx, pool, ms[:at], quiet); err != nil {
		t.Fatal(err)
	}
	// The previous release's insert.
	oldInvite := func(hash string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`INSERT INTO server_invites (code_hash, created_by, created_device_id, expires_at)
			 VALUES ($1, NULL, NULL, now() + interval '7 days')`, []byte(hash)); err != nil {
			t.Fatal(err)
		}
	}
	oldInvite("before")
	if err := apply(ctx, pool, ms[:at+1], quiet); err != nil {
		t.Fatalf("migrate over existing rows: %v", err)
	}
	oldInvite("after")
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM server_invites WHERE befriend`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("%d codes make friends, want 2", n)
	}
}
