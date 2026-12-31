package perf

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// noSeqScanTables are the tables that grow with history. A Seq Scan on any of
// them in a pull or push plan means a query stopped using its index.
var noSeqScanTables = []string{
	"workouts", "exercise_entries", "sets", "reactions", "workout_reactions", "comments", "applied_ops",
	"custom_exercises", "routines", "routine_folders", "body_weights", "exercise_notes", "exercise_settings",
	"inbox_marks",
}

type tracedQuery struct {
	sql  string
	args []any
}

// maxArgSetsPerSQL bounds how many distinct argument lists are EXPLAINed for
// one SQL string. The same pull query runs with a narrow bound (rev > tip-1)
// and a wide one (rev > 0 on first sync), and the planner can pick different
// plans for each.
const maxArgSetsPerSQL = 3

// queryRecorder captures every statement pgx sends, including batched ones,
// keeping up to maxArgSetsPerSQL distinct argument lists per SQL string.
type queryRecorder struct {
	mu    sync.Mutex
	seen  map[string]map[string]bool
	order []tracedQuery
}

func (r *queryRecorder) add(sql string, args []any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.seen == nil {
		r.seen = map[string]map[string]bool{}
	}
	key := argsKey(args)
	sets := r.seen[sql]
	if sets == nil {
		sets = map[string]bool{}
		r.seen[sql] = sets
	}
	if sets[key] || len(sets) >= maxArgSetsPerSQL {
		return
	}
	sets[key] = true
	r.order = append(r.order, tracedQuery{sql: sql, args: append([]any(nil), args...)})
}

// argsKey identifies an argument list by value. Pointers are dereferenced so
// two *uuid.UUID holding the same UUID count as one list.
func argsKey(args []any) string {
	var b strings.Builder
	for _, a := range args {
		v := reflect.ValueOf(a)
		for v.Kind() == reflect.Pointer && !v.IsNil() {
			v = v.Elem()
		}
		if v.IsValid() && v.Kind() != reflect.Pointer { // the loop stops only at a non-pointer or a nil pointer
			fmt.Fprintf(&b, "%v|", v.Interface())
		} else {
			b.WriteString("<nil>|")
		}
	}
	return b.String()
}

// distinctSQL returns each recorded SQL string once, in first-seen order.
func (r *queryRecorder) distinctSQL() []string {
	var out []string
	done := map[string]bool{}
	for _, q := range r.order {
		if !done[q.sql] {
			done[q.sql] = true
			out = append(out, q.sql)
		}
	}
	return out
}

func (r *queryRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	r.add(d.SQL, d.Args)
	return ctx
}
func (r *queryRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (r *queryRecorder) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}
func (r *queryRecorder) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	r.add(d.SQL, d.Args)
}
func (r *queryRecorder) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

// TestSyncQueryPlansUseIndexes runs real pulls and pushes against the seeded
// 50k-set database (after ANALYZE), captures every statement, and checks
// EXPLAIN (ANALYZE, FORMAT JSON) for Seq Scans on history tables.
//
// Every recorded argument list is checked twice. With the planner's normal
// settings, a Seq Scan on a table with at least minRowsForPlannerCheck rows
// fails the test. Then with enable_seqscan = off, any Seq Scan at all fails:
// Postgres only falls back to one then when no index can serve the query.
// That pass covers the tiny tables (25 routines, 15 folders, 25 custom
// exercises), where a Seq Scan is the planner's correct choice today but a
// missing index would hurt once they grow.
//
// Each SQL string also gets EXPLAIN (GENERIC_PLAN), checked like the first
// pass. pgx caches prepared statements, and after five executions Postgres
// may switch a statement to its generic plan, which sees no parameter values.
func TestSyncQueryPlansUseIndexes(t *testing.T) {
	es, fx := seededTest(t)
	ctx := context.Background()

	rec := &queryRecorder{}
	cfg := es.Pool.Config()
	cfg.ConnConfig.Tracer = rec
	tpool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer tpool.Close()
	svc := syncsvc.New(tpool, syncsvc.Options{})

	exerciseQueries(t, ctx, svc, es, fx)

	rowsByTable := tableRows(t, ctx, es.Pool)
	check := func(plan map[string]any, mode, sql string, allTables bool) {
		for _, rel := range seqScans(plan) {
			if !slices.Contains(noSeqScanTables, rel) {
				continue
			}
			if !allTables && rowsByTable[rel] < minRowsForPlannerCheck {
				continue
			}
			t.Errorf("Seq Scan on %s [%s] in:\n%s", rel, mode, oneLine(sql))
		}
	}
	var plans int
	for _, q := range rec.order {
		if !explainable(q.sql) {
			continue
		}
		plans++
		check(explainPlan(t, ctx, es.Pool, q, false), "default planner", q.sql, false)
		check(explainPlan(t, ctx, es.Pool, q, true), "enable_seqscan=off (no usable index)", q.sql, true)
	}
	var statements int
	for _, sql := range rec.distinctSQL() {
		if !explainable(sql) {
			continue
		}
		statements++
		check(explainGeneric(t, ctx, es.Pool, sql), "generic plan", sql, false)
	}
	if statements < 30 {
		t.Fatalf("only %d statements captured; the recorder or the exercise ops are broken", statements)
	}
	t.Logf("checked %d distinct statements, %d argument lists", statements, plans)
}

// exerciseQueries drives every pull path and most push paths: inserts,
// updates, cascading deletes, a reaction, and rejections that load `current`.
func exerciseQueries(t *testing.T, ctx context.Context, svc *syncsvc.Service, es *EmbeddedServer, fx *SyncFixture) {
	t.Helper()
	me, friend := es.Users[3], es.Users[4]

	// Pulls: fast path, one friend workout, first page.
	if err := fx.pushSets(ctx, 4, 0, 1); err != nil {
		t.Fatal(err)
	}
	for _, lag := range []*uuid.UUID{nil, &friend.ID} {
		c, err := fx.cursorAtTip(ctx, 3, lag)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Pull(ctx, me.ID, syncsvc.ProtocolSocial, c, syncsvc.DefaultPullLimit); err != nil {
			t.Fatal(err)
		}
	}
	for _, protocol := range []int{1, syncsvc.ProtocolSocial, syncsvc.ProtocolInbox} {
		if _, err := svc.Pull(ctx, me.ID, protocol, "", DefaultFirstSyncLimit); err != nil {
			t.Fatal(err)
		}
	}

	push := func(ops []PushOp, wantStatus string) {
		t.Helper()
		for i := range ops {
			ops[i].OpID = mustV7()
		}
		batches, err := BuildPushBatches(me.ID, ops, MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := svc.Push(ctx, me.ID, me.DeviceIDs[0], rawOpsFromPayload(t, batches[0].Payload))
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range resp.Results {
			if r.Status != wantStatus {
				t.Fatalf("op %s: status %s (%s %s), want %s", r.OpID, r.Status, r.Code, r.Message, wantStatus)
			}
		}
	}

	// Existing rows of every simple entity, re-pushed as updates.
	firstOf := map[string]PushOp{}
	for _, op := range fx.ds.EntityPushOpsForUser(me.ID) {
		if _, ok := firstOf[op.Entity]; !ok && op.Kind == "upsert" {
			firstOf[op.Entity] = op
		}
	}
	reactions := fx.ds.ReactionPushOpsForUser(me.ID)
	if len(reactions) == 0 {
		t.Fatal("dataset has no reactions for user 3")
	}
	var updates []PushOp
	for _, e := range []string{"profile", "customExercise", "routineFolder", "routine", "bodyWeight"} {
		op, ok := firstOf[e]
		if !ok {
			t.Fatalf("dataset has no %s for user 3", e)
		}
		updates = append(updates, op)
	}
	updates = append(updates, reactions[0])

	// Fresh copies of a folder and a routine, so the deletes below never hit
	// seeded rows and the test can run again on the same database.
	fresh := func(op PushOp) PushOp {
		fields := make(map[string]any, len(op.Fields))
		for k, v := range op.Fields {
			fields[k] = v
		}
		return PushOp{Entity: op.Entity, ID: mustV7(), Kind: "upsert", Fields: fields}
	}
	newFolder, newRoutine := fresh(firstOf["routineFolder"]), fresh(firstOf["routine"])
	newBodyWeight := mustV7()
	noteExercise := mustV7()
	newNote := syncsvc.ExerciseNoteID(me.ID, noteExercise)
	newSetting := syncsvc.ExerciseSettingID(me.ID, noteExercise)
	markKey := "cheer:" + noteExercise.String()
	newMark := syncsvc.InboxMarkID(me.ID, markKey)

	wid, eid, sid := mustV7(), mustV7(), mustV7()
	now := formatWireTime(fx.ds.Config.ReferenceTime)
	created := []PushOp{
		{Entity: "workout", ID: wid, Kind: "upsert", Fields: map[string]any{
			"title": "Plan check", "notes": nil, "startedAt": now, "finishedAt": nil, "routineId": nil, "source": "app",
		}},
		{Entity: "exerciseEntry", ID: eid, Kind: "upsert", Fields: map[string]any{
			"workoutId": wid, "exerciseId": fx.ds.ExerciseEntries[0].ExerciseID, "position": 0,
			"supersetGroup": nil, "restSeconds": nil, "sides": nil, "notes": nil,
		}},
		{Entity: "set", ID: sid, Kind: "upsert", Fields: map[string]any{
			"workoutId": wid, "entryId": eid, "position": 0, "type": "normal", "weightG": 60000, "reps": 5,
			"durationS": nil, "distanceM": nil, "rpe": nil, "completedAt": now, "prKinds": []string{},
		}},
		{Entity: "bodyWeight", ID: newBodyWeight, Kind: "upsert", Fields: map[string]any{"measuredAt": now, "weightG": 80000}},
		{Entity: "exerciseNote", ID: newNote, Kind: "upsert", Fields: map[string]any{"exerciseId": noteExercise, "text": "Seat 4"}},
		{Entity: "exerciseSetting", ID: newSetting, Kind: "upsert", Fields: map[string]any{"exerciseId": noteExercise, "doneAs": "left"}},
		{Entity: "inboxMark", ID: newMark, Kind: "upsert", Fields: map[string]any{"key": markKey, "seenAt": now}},
		newFolder, newRoutine,
	}
	push(append(created, updates...), "applied")

	// Updates of the rows just created, then cascading deletes.
	push([]PushOp{
		{Entity: "set", ID: sid, Kind: "upsert", Fields: map[string]any{"reps": 6}},
		{Entity: "exerciseEntry", ID: eid, Kind: "upsert", Fields: map[string]any{"restSeconds": 90}},
		{Entity: "workout", ID: wid, Kind: "upsert", Fields: map[string]any{"title": "Plan check 2"}},
		{Entity: "exerciseNote", ID: newNote, Kind: "upsert", Fields: map[string]any{"text": nil}},
		{Entity: "exerciseSetting", ID: newSetting, Kind: "upsert", Fields: map[string]any{"doneAs": "right"}},
		{Entity: "inboxMark", ID: newMark, Kind: "upsert", Fields: map[string]any{"clearedAt": now}},
	}, "applied")
	push([]PushOp{
		{Entity: "set", ID: sid, Kind: "delete"},
		{Entity: "exerciseEntry", ID: eid, Kind: "delete"},
		{Entity: "workout", ID: wid, Kind: "delete"},
		{Entity: "bodyWeight", ID: newBodyWeight, Kind: "delete"},
		{Entity: "routine", ID: newRoutine.ID, Kind: "delete"},
		{Entity: "routineFolder", ID: newFolder.ID, Kind: "delete"},
	}, "applied")

	// Rejections load `current` for the client.
	var friendSet SetRecord
	for _, s := range fx.ds.Sets {
		if s.OwnerID == friend.ID {
			friendSet = s
			break
		}
	}
	push([]PushOp{
		{Entity: "set", ID: sid, Kind: "upsert", Fields: map[string]any{"reps": 7}},
		{Entity: "set", ID: friendSet.ID, Kind: "upsert", Fields: map[string]any{"reps": 7}},
		{Entity: "workout", ID: wid, Kind: "upsert", Fields: map[string]any{"title": "gone"}},
		{Entity: "routine", ID: newRoutine.ID, Kind: "upsert", Fields: map[string]any{"name": "gone"}},
		{Entity: "exerciseNote", ID: newNote, Kind: "upsert", Fields: map[string]any{"text": 1}},
	}, "rejected")

	// Reactions and comments on a friend's workout, and hiding one's own.
	comment := mustV7()
	push([]PushOp{
		{Entity: "reaction", ID: syncsvc.WorkoutReactionID(me.ID, friendSet.WorkoutID), Kind: "upsert", Fields: map[string]any{"workoutId": friendSet.WorkoutID, "emoji": "🔥", "removed": false}},
		{Entity: "comment", ID: comment, Kind: "upsert", Fields: map[string]any{"workoutId": friendSet.WorkoutID, "text": "Plan check"}},
	}, "applied")
	push([]PushOp{
		{Entity: "reaction", ID: syncsvc.WorkoutReactionID(me.ID, friendSet.WorkoutID), Kind: "upsert", Fields: map[string]any{"removed": true}},
		{Entity: "comment", ID: comment, Kind: "delete"},
	}, "applied")
	hidden := mustV7()
	push([]PushOp{{Entity: "workout", ID: hidden, Kind: "upsert", Fields: map[string]any{"title": "Hidden", "startedAt": now, "private": true}}}, "applied")
	push([]PushOp{{Entity: "workout", ID: hidden, Kind: "delete"}}, "applied")

	// Retention purge. Use a window that deletes nothing so later tests and
	// benchmarks see the same table.
	if _, err := svc.PurgeAppliedOps(ctx, 100*365*24*time.Hour); err != nil {
		t.Fatal(err)
	}
}

func explainable(sql string) bool {
	s := strings.ToUpper(strings.TrimSpace(sql))
	switch {
	case strings.HasPrefix(s, "SELECT"), strings.HasPrefix(s, "UPDATE"), strings.HasPrefix(s, "DELETE"), strings.HasPrefix(s, "WITH"):
		return true
	case strings.HasPrefix(s, "INSERT"):
		// INSERT ... VALUES never scans; INSERT ... SELECT can.
		return strings.Contains(s, "SELECT")
	}
	return false
}

// explainPlan runs EXPLAIN ANALYZE inside a transaction it rolls back, so
// writes leave no trace.
func explainPlan(t *testing.T, ctx context.Context, pool *pgxpool.Pool, q tracedQuery, noSeqScan bool) map[string]any {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if noSeqScan {
		if _, err := tx.Exec(ctx, "SET LOCAL enable_seqscan = off"); err != nil {
			t.Fatal(err)
		}
	}
	var raw []byte
	if err := tx.QueryRow(ctx, "EXPLAIN (ANALYZE, FORMAT JSON) "+q.sql, q.args...).Scan(&raw); err != nil {
		t.Fatalf("explain %s: %v", oneLine(q.sql), err)
	}
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil || len(out) == 0 {
		t.Fatalf("decode plan: %v", err)
	}
	return out[0]
}

// explainGeneric plans sql without parameter values, as a cached prepared
// statement may be planned (Postgres 16+).
func explainGeneric(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string) map[string]any {
	t.Helper()
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	// Raw simple query: pgx would refuse $n placeholders with no arguments.
	res, err := conn.Conn().PgConn().Exec(ctx, "EXPLAIN (GENERIC_PLAN, FORMAT JSON) "+sql).ReadAll()
	if err != nil {
		t.Fatalf("explain generic %s: %v", oneLine(sql), err)
	}
	if len(res) != 1 || len(res[0].Rows) != 1 {
		t.Fatalf("explain generic %s: unexpected result shape", oneLine(sql))
	}
	raw := res[0].Rows[0][0]
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil || len(out) == 0 {
		t.Fatalf("decode plan: %v", err)
	}
	return out[0]
}

// seqScans returns the relation of every Seq Scan node in plan.
func seqScans(node map[string]any) []string {
	var out []string
	if p, ok := node["Plan"].(map[string]any); ok {
		return seqScans(p)
	}
	if node["Node Type"] == "Seq Scan" {
		rel, _ := node["Relation Name"].(string)
		out = append(out, rel)
	}
	if kids, ok := node["Plans"].([]any); ok {
		for _, k := range kids {
			if m, ok := k.(map[string]any); ok {
				out = append(out, seqScans(m)...)
			}
		}
	}
	return out
}

// minRowsForPlannerCheck is where the default-planner pass starts to apply.
// Every history table in the seeded dataset is above it except
// custom_exercises, routines, routine_folders, exercise_notes, exercise_settings
// and inbox_marks.
const minRowsForPlannerCheck = 1000

// tableRows reads planner row estimates (accurate right after ANALYZE).
func tableRows(t *testing.T, ctx context.Context, pool *pgxpool.Pool) map[string]int64 {
	t.Helper()
	rows, err := pool.Query(ctx, `SELECT relname, reltuples::bigint FROM pg_class WHERE relname = ANY($1) AND relkind = 'r'`, noSeqScanTables)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var name string
		var n int64
		if err := rows.Scan(&name, &n); err != nil {
			t.Fatal(err)
		}
		out[name] = n
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(out) != len(noSeqScanTables) {
		t.Fatalf("pg_class has %d of %d tables: %v", len(out), len(noSeqScanTables), out)
	}
	return out
}

func oneLine(sql string) string {
	return strings.Join(strings.Fields(sql), " ")
}
