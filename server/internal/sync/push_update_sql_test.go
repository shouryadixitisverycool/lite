package sync

import (
	"context"
	"encoding/json"
	"log/slog"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

func mustRawJSON(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal %T: %v", v, err)
	}
	return b
}

func makeUpsertOp(t *testing.T, entity string, id uuid.UUID, fields map[string]any) RawOp {
	t.Helper()
	return RawOp{
		OpID:   uuid.Must(uuid.NewV7()),
		Entity: mustRawJSON(t, entity),
		ID:     mustRawJSON(t, id),
		Kind:   mustRawJSON(t, KindUpsert),
		Fields: mustRawJSON(t, fields),
		HasFld: true,
	}
}

func makeParsedOp(t *testing.T, entity string, id uuid.UUID, fields map[string]any) parsedOp {
	t.Helper()
	p := parseOpShape(makeUpsertOp(t, entity, id, fields))
	if p.tooLarge || p.shapeErr != "" {
		t.Fatalf("unexpected shape error for %s: tooLarge=%v shapeErr=%q", entity, p.tooLarge, p.shapeErr)
	}
	return p
}

// checkBoundValues checks that each "column = $n" in an UPDATE is bound to the
// value the op sent for that column, so two swapped columns fail the test.
func checkBoundValues(t *testing.T, sql string, args []any, fields map[string]any, id uuid.UUID, now time.Time) {
	t.Helper()
	_, rest, _ := strings.Cut(sql, " SET ")
	setList, _, _ := strings.Cut(rest, " WHERE ")
	cols := strings.Split(setList, ", ")
	if len(cols) != len(args)-1 {
		t.Fatalf("got %d columns for %d args", len(cols), len(args))
	}
	for i, assignment := range cols {
		col, _, _ := strings.Cut(assignment, " = ")
		var want any
		switch col {
		case "rev":
			want = 1
		case "updated_at":
			want = now
		default:
			parts := strings.Split(col, "_")
			for j := 1; j < len(parts); j++ {
				parts[j] = strings.ToUpper(parts[j][:1]) + parts[j][1:]
			}
			field := strings.Join(parts, "")
			v, ok := fields[field]
			if !ok {
				t.Fatalf("column %s has no field %s in the op", col, field)
			}
			want = v
		}
		if got, want := normalizeJSON(t, args[i]), normalizeJSON(t, want); !reflect.DeepEqual(got, want) {
			t.Fatalf("column %s bound to %v, want %v", col, got, want)
		}
	}
	if got := args[len(args)-1]; got != id {
		t.Fatalf("WHERE bound to %v, want %v", got, id)
	}
}

// normalizeJSON round-trips v through JSON so typed args and raw op fields
// compare equal. Timestamps become time.Time in UTC.
func normalizeJSON(t *testing.T, v any) any {
	t.Helper()
	raw, ok := v.([]byte)
	if !ok {
		raw = mustRawJSON(t, v)
	}
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal %s: %v", raw, err)
	}
	if s, ok := out.(string); ok {
		if ts, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return ts.UTC()
		}
	}
	return dropNullKeys(out)
}

// dropNullKeys removes null object keys, because the server stores omitted
// routine fields as explicit nulls.
func dropNullKeys(v any) any {
	switch v := v.(type) {
	case map[string]any:
		for k, item := range v {
			if item == nil {
				delete(v, k)
			} else {
				v[k] = dropNullKeys(item)
			}
		}
	case []any:
		for i, item := range v {
			v[i] = dropNullKeys(item)
		}
	}
	return v
}

// TestCanonicalUpdateSQLUnit checks that all 8 dynamic UPDATE builders always
// emit the exact same column order across repeated runs, and handle empty or
// immutable-only updates cleanly.
func TestCanonicalUpdateSQLUnit(t *testing.T) {
	userID := uuid.Must(uuid.NewV7())
	workoutID := uuid.Must(uuid.NewV7())
	entryID := uuid.Must(uuid.NewV7())
	setID := uuid.Must(uuid.NewV7())
	customExID := uuid.Must(uuid.NewV7())
	folderID := uuid.Must(uuid.NewV7())
	routineID := uuid.Must(uuid.NewV7())
	bwID := uuid.Must(uuid.NewV7())
	exerciseID := uuid.Must(uuid.NewV7())
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

	newState := func() *pushState {
		st := newPushState()
		st.profileExists = true
		st.workouts[workoutID] = &workoutState{id: workoutID, ownerID: userID, source: "app"}
		st.entries[entryID] = &entryState{id: entryID, ownerID: userID, workoutID: workoutID}
		st.sets[setID] = &setState{id: setID, ownerID: userID, workoutID: workoutID, entryID: entryID}
		st.customExercises[customExID] = &customExerciseState{id: customExID, ownerID: userID, kind: "weightReps"}
		st.routineFolders[folderID] = &simpleRowState{id: folderID, ownerID: userID}
		st.routines[routineID] = &simpleRowState{id: routineID, ownerID: userID}
		st.bodyWeights[bwID] = &simpleRowState{id: bwID, ownerID: userID}
		return st
	}

	cases := []struct {
		name    string
		entity  string
		id      uuid.UUID
		fields  map[string]any
		wantSQL string
		wantArg int
	}{
		{
			name:   "profile_all_fields",
			entity: EntityProfile,
			id:     userID,
			fields: map[string]any{
				"displayName":      "Lifter",
				"weightUnit":       "lb",
				"privateByDefault": true,
			},
			wantSQL: "UPDATE profiles SET display_name = $1, weight_unit = $2, private_by_default = $3, rev = $4, updated_at = $5 WHERE user_id = $6",
			wantArg: 6,
		},
		{
			name:    "profile_empty",
			entity:  EntityProfile,
			id:      userID,
			fields:  map[string]any{},
			wantSQL: "UPDATE profiles SET rev = $1, updated_at = $2 WHERE user_id = $3",
			wantArg: 3,
		},
		{
			name:   "workout_all_fields",
			entity: EntityWorkout,
			id:     workoutID,
			fields: map[string]any{
				"title":      "Push Day",
				"notes":      "Strong session",
				"startedAt":  "2026-12-20T09:00:00.000Z",
				"finishedAt": "2026-12-20T10:00:00.000Z",
				"routineId":  routineID,
				"source":     "app",
				"private":    true,
			},
			wantSQL: "UPDATE workouts SET title = $1, notes = $2, started_at = $3, finished_at = $4, routine_id = $5, private = $6, rev = $7, updated_at = $8 WHERE id = $9",
			wantArg: 9,
		},
		{
			name:    "workout_immutable_only",
			entity:  EntityWorkout,
			id:      workoutID,
			fields:  map[string]any{"source": "app"},
			wantSQL: "UPDATE workouts SET rev = $1, updated_at = $2 WHERE id = $3",
			wantArg: 3,
		},
		{
			name:   "entry_all_fields",
			entity: EntityExerciseEntry,
			id:     entryID,
			fields: map[string]any{
				"workoutId":     workoutID,
				"exerciseId":    exerciseID,
				"position":      3,
				"supersetGroup": 1,
				"restSeconds":   90,
				"sides":         2,
				"notes":         "Slow eccentric",
			},
			wantSQL: "UPDATE exercise_entries SET exercise_id = $1, position = $2, superset_group = $3, rest_seconds = $4, sides = $5, notes = $6, updated_at = $7 WHERE id = $8",
			wantArg: 8,
		},
		{
			name:    "entry_immutable_only",
			entity:  EntityExerciseEntry,
			id:      entryID,
			fields:  map[string]any{"workoutId": workoutID},
			wantSQL: "UPDATE exercise_entries SET updated_at = $1 WHERE id = $2",
			wantArg: 2,
		},
		{
			name:   "set_all_fields",
			entity: EntitySet,
			id:     setID,
			fields: map[string]any{
				"workoutId":        workoutID,
				"entryId":          entryID,
				"position":         1,
				"type":             "normal",
				"weightG":          80000,
				"reps":             8,
				"durationS":        45,
				"distanceM":        100,
				"rpe":              8.5,
				"completedAt":      "2026-12-20T09:30:00.000Z",
				"prKinds":          []string{"weight", "oneRm"},
				"side":             "left",
				"otherWeightG":     75000,
				"otherReps":        7,
				"otherCompletedAt": "2026-12-20T09:31:00.000Z",
			},
			wantSQL: "UPDATE sets SET position = $1, type = $2, weight_g = $3, reps = $4, duration_s = $5, distance_m = $6, rpe = $7, completed_at = $8, pr_kinds = $9, side = $10, other_weight_g = $11, other_reps = $12, other_completed_at = $13, updated_at = $14 WHERE id = $15",
			wantArg: 15,
		},
		{
			name:    "set_immutable_only",
			entity:  EntitySet,
			id:      setID,
			fields:  map[string]any{"workoutId": workoutID, "entryId": entryID},
			wantSQL: "UPDATE sets SET updated_at = $1 WHERE id = $2",
			wantArg: 2,
		},
		{
			name:   "custom_exercise_all_fields",
			entity: EntityCustomExercise,
			id:     customExID,
			fields: map[string]any{
				"name":             "Incline Press",
				"kind":             "weightReps",
				"equipment":        "dumbbell",
				"primaryMuscles":   []string{"chest"},
				"secondaryMuscles": []string{"triceps"},
				"archived":         true,
				"sides":            2,
			},
			wantSQL: "UPDATE custom_exercises SET name = $1, equipment = $2, primary_muscles = $3, secondary_muscles = $4, archived = $5, sides = $6, rev = $7, updated_at = $8 WHERE id = $9",
			wantArg: 9,
		},
		{
			name:   "routine_folder_all_fields",
			entity: EntityRoutineFolder,
			id:     folderID,
			fields: map[string]any{
				"name":     "Upper Split",
				"position": 3,
			},
			wantSQL: "UPDATE routine_folders SET name = $1, position = $2, rev = $3, updated_at = $4 WHERE id = $5",
			wantArg: 5,
		},
		{
			name:   "routine_all_fields",
			entity: EntityRoutine,
			id:     routineID,
			fields: map[string]any{
				"name":       "Push A",
				"folderId":   folderID,
				"position":   1,
				"notes":      "Warm up shoulders",
				"exercises":  []map[string]any{{"exerciseId": exerciseID, "sets": []map[string]any{{"type": "normal", "reps": 8}}}},
				"weekdays":   []int{1, 4},
				"rightSides": []map[string]any{{"exerciseId": exerciseID, "setNumber": 1, "weightG": 20000, "reps": 8, "rightWeightG": 20000, "rightReps": 8}},
			},
			wantSQL: "UPDATE routines SET name = $1, folder_id = $2, position = $3, notes = $4, exercises = $5, weekdays = $6, right_sides = $7, rev = $8, updated_at = $9 WHERE id = $10",
			wantArg: 10,
		},
		{
			name:   "body_weight_all_fields",
			entity: EntityBodyWeight,
			id:     bwID,
			fields: map[string]any{
				"measuredAt": "2026-12-20T07:00:00.000Z",
				"weightG":    78500,
			},
			wantSQL: "UPDATE body_weights SET measured_at = $1, weight_g = $2, rev = $3, updated_at = $4 WHERE id = $5",
			wantArg: 5,
		},
		{
			name:    "custom_exercise_empty",
			entity:  EntityCustomExercise,
			id:      customExID,
			fields:  map[string]any{},
			wantSQL: "UPDATE custom_exercises SET rev = $1, updated_at = $2 WHERE id = $3",
			wantArg: 3,
		},
		{
			name:    "routine_folder_empty",
			entity:  EntityRoutineFolder,
			id:      folderID,
			fields:  map[string]any{},
			wantSQL: "UPDATE routine_folders SET rev = $1, updated_at = $2 WHERE id = $3",
			wantArg: 3,
		},
		{
			name:    "routine_empty",
			entity:  EntityRoutine,
			id:      routineID,
			fields:  map[string]any{},
			wantSQL: "UPDATE routines SET rev = $1, updated_at = $2 WHERE id = $3",
			wantArg: 3,
		},
		{
			name:    "body_weight_empty",
			entity:  EntityBodyWeight,
			id:      bwID,
			fields:  map[string]any{},
			wantSQL: "UPDATE body_weights SET rev = $1, updated_at = $2 WHERE id = $3",
			wantArg: 3,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for i := range 50 {
				op := makeParsedOp(t, tc.entity, tc.id, tc.fields)
				st := newState()
				batch := &pgx.Batch{}
				touched := make(map[uuid.UUID]struct{})
				var rev int64
				takeRev := func() int64 {
					rev++
					return rev
				}
				res, err := applyOp(userID, &op, st, takeRev, now, batch, touched)
				if err != nil {
					t.Fatalf("iter %d: applyOp error: %v", i, err)
				}
				if res.Status != "applied" {
					t.Fatalf("iter %d: got status=%s code=%s msg=%s", i, res.Status, res.Code, res.Message)
				}
				if len(batch.QueuedQueries) != 1 {
					t.Fatalf("iter %d: got %d queued queries, want 1", i, len(batch.QueuedQueries))
				}
				q := batch.QueuedQueries[0]
				if q.SQL != tc.wantSQL {
					t.Fatalf("iter %d: SQL mismatch\n got: %s\nwant: %s", i, q.SQL, tc.wantSQL)
				}
				if len(q.Arguments) != tc.wantArg {
					t.Fatalf("iter %d: got %d args, want %d", i, len(q.Arguments), tc.wantArg)
				}
				checkBoundValues(t, q.SQL, q.Arguments, tc.fields, tc.id, now)
			}
		})
	}
}

type updateSQLTracer struct {
	mu      sync.Mutex
	active  bool
	byTable map[string]map[string]int
}

func newUpdateSQLTracer() *updateSQLTracer {
	return &updateSQLTracer{byTable: make(map[string]map[string]int)}
}

func (tr *updateSQLTracer) setActive(v bool) {
	tr.mu.Lock()
	tr.active = v
	tr.mu.Unlock()
}

func (tr *updateSQLTracer) record(sql string) {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if !tr.active {
		return
	}
	trimmed := strings.TrimSpace(sql)
	if !strings.HasPrefix(trimmed, "UPDATE ") {
		return
	}
	rest := strings.TrimPrefix(trimmed, "UPDATE ")
	table, _, ok := strings.Cut(rest, " ")
	if !ok {
		return
	}
	if tr.byTable[table] == nil {
		tr.byTable[table] = make(map[string]int)
	}
	tr.byTable[table][trimmed]++
}

func (tr *updateSQLTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.record(data.SQL)
	return ctx
}
func (tr *updateSQLTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (tr *updateSQLTracer) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}
func (tr *updateSQLTracer) TraceBatchQuery(_ context.Context, _ *pgx.Conn, data pgx.TraceBatchQueryData) {
	tr.record(data.SQL)
}
func (tr *updateSQLTracer) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

// TestCanonicalUpdateSQLIntegration verifies against real PostgreSQL that:
//  1. 50 repeated multi-field updates on each of the 8 entities produce a single
//     SQL statement and a single pg_prepared_statements entry per table.
//  2. Explicit null clears nullable columns while omitted fields preserve prior
//     values.
func TestCanonicalUpdateSQLIntegration(t *testing.T) {
	dbURL := dbtest.NewDatabase(t)
	ctx := context.Background()

	discardLog := slog.New(slog.DiscardHandler)
	migratePool, err := db.Open(ctx, dbURL, discardLog)
	if err != nil {
		t.Fatalf("open migrate pool: %v", err)
	}
	if err := db.Migrate(ctx, migratePool, discardLog); err != nil {
		migratePool.Close()
		t.Fatalf("migrate: %v", err)
	}
	migratePool.Close()

	tracer := newUpdateSQLTracer()
	cfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		t.Fatalf("parse pool config: %v", err)
	}
	// Pin to 1 connection so pg_prepared_statements reflects every prepared query.
	cfg.MaxConns = 1
	cfg.MinConns = 1
	cfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer pool.Close()

	userID := uuid.Must(uuid.NewV7())
	deviceID := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, username, password_hash) VALUES ($1, $2, $3)`,
		userID, "canonical_test_user", "unused-hash"); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(ctx,
		`INSERT INTO profiles (user_id, display_name, weight_unit, rev, updated_at) VALUES ($1, 'Starter', 'kg', 1, $2) ON CONFLICT (user_id) DO NOTHING`,
		userID, now); err != nil {
		t.Fatalf("insert profile: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO sync_state (user_id, rev, friend_rev) VALUES ($1, 1, 1) ON CONFLICT (user_id) DO NOTHING`,
		userID); err != nil {
		t.Fatalf("insert sync_state: %v", err)
	}

	svc := New(pool, Options{Now: func() time.Time { return now }})

	workoutID := uuid.Must(uuid.NewV7())
	entryID := uuid.Must(uuid.NewV7())
	setID := uuid.Must(uuid.NewV7())
	customExID := uuid.Must(uuid.NewV7())
	folderID := uuid.Must(uuid.NewV7())
	routineID := uuid.Must(uuid.NewV7())
	bwID := uuid.Must(uuid.NewV7())
	exerciseID := uuid.Must(uuid.NewV7())

	pushMustApply := func(ops ...RawOp) {
		t.Helper()
		resp, err := svc.Push(ctx, userID, deviceID, ops)
		if err != nil {
			t.Fatalf("Push failed: %v", err)
		}
		for _, r := range resp.Results {
			if r.Status != "applied" {
				t.Fatalf("op %s not applied: status=%s code=%s msg=%s", r.OpID, r.Status, r.Code, r.Message)
			}
		}
	}

	// Seed one row in every updatable table with all nullable fields populated.
	pushMustApply(
		makeUpsertOp(t, EntityCustomExercise, customExID, map[string]any{
			"name":             "Bulgarian Split Squat",
			"kind":             "weightReps",
			"equipment":        "dumbbell",
			"primaryMuscles":   []string{"quads"},
			"secondaryMuscles": []string{"glutes"},
			"archived":         false,
			"sides":            2,
		}),
		makeUpsertOp(t, EntityRoutineFolder, folderID, map[string]any{
			"name":     "Strength",
			"position": 0,
		}),
		makeUpsertOp(t, EntityRoutine, routineID, map[string]any{
			"name":       "Lower A",
			"folderId":   folderID,
			"position":   0,
			"notes":      "Knee sleeves",
			"exercises":  []map[string]any{{"exerciseId": exerciseID, "sets": []map[string]any{{"type": "normal", "reps": 5}}}},
			"weekdays":   []int{1, 3},
			"rightSides": []map[string]any{},
		}),
		makeUpsertOp(t, EntityWorkout, workoutID, map[string]any{
			"title":      "Lower Session",
			"notes":      "Felt good",
			"startedAt":  "2026-12-20T09:00:00.000Z",
			"finishedAt": "2026-12-20T10:00:00.000Z",
			"routineId":  routineID,
			"source":     "app",
			"private":    false,
		}),
		makeUpsertOp(t, EntityExerciseEntry, entryID, map[string]any{
			"workoutId":     workoutID,
			"exerciseId":    exerciseID,
			"position":      0,
			"supersetGroup": 2,
			"restSeconds":   120,
			"sides":         2,
			"notes":         "Pause at bottom",
		}),
		makeUpsertOp(t, EntitySet, setID, map[string]any{
			"workoutId":        workoutID,
			"entryId":          entryID,
			"position":         0,
			"type":             "normal",
			"weightG":          100000,
			"reps":             5,
			"durationS":        30,
			"distanceM":        50,
			"rpe":              8.5,
			"completedAt":      "2026-12-20T09:15:00.000Z",
			"prKinds":          []string{"weight"},
			"side":             "left",
			"otherWeightG":     95000,
			"otherReps":        5,
			"otherCompletedAt": "2026-12-20T09:16:00.000Z",
		}),
		makeUpsertOp(t, EntityBodyWeight, bwID, map[string]any{
			"measuredAt": "2026-12-20T07:00:00.000Z",
			"weightG":    80000,
		}),
	)

	t.Run("DeterministicPreparedStatements", func(t *testing.T) {
		tracer.setActive(true)
		defer tracer.setActive(false)

		const updates = 50
		for i := range updates {
			pushMustApply(
				makeUpsertOp(t, EntityProfile, userID, map[string]any{
					"displayName":      "Lifter",
					"weightUnit":       "kg",
					"privateByDefault": i%2 == 0,
				}),
				makeUpsertOp(t, EntityWorkout, workoutID, map[string]any{
					"title":      "Lower Session",
					"notes":      "Updated note",
					"startedAt":  "2026-12-20T09:00:00.000Z",
					"finishedAt": "2026-12-20T10:05:00.000Z",
					"routineId":  routineID,
					"private":    i%2 == 1,
				}),
				makeUpsertOp(t, EntityExerciseEntry, entryID, map[string]any{
					"exerciseId":    exerciseID,
					"position":      i,
					"supersetGroup": 2,
					"restSeconds":   90,
					"sides":         2,
					"notes":         "Updated entry note",
				}),
				makeUpsertOp(t, EntitySet, setID, map[string]any{
					"position":         i,
					"type":             "normal",
					"weightG":          100000 + i*500,
					"reps":             5,
					"durationS":        30,
					"distanceM":        50,
					"rpe":              8.5,
					"completedAt":      "2026-12-20T09:15:00.000Z",
					"prKinds":          []string{"weight"},
					"side":             "left",
					"otherWeightG":     95000,
					"otherReps":        5,
					"otherCompletedAt": "2026-12-20T09:16:00.000Z",
				}),
				makeUpsertOp(t, EntityCustomExercise, customExID, map[string]any{
					"name":             "Bulgarian Split Squat",
					"equipment":        "dumbbell",
					"primaryMuscles":   []string{"quads"},
					"secondaryMuscles": []string{"glutes"},
					"archived":         false,
					"sides":            2,
				}),
				makeUpsertOp(t, EntityRoutineFolder, folderID, map[string]any{
					"name":     "Strength",
					"position": i,
				}),
				makeUpsertOp(t, EntityRoutine, routineID, map[string]any{
					"name":       "Lower A",
					"folderId":   folderID,
					"position":   i,
					"notes":      "Knee sleeves",
					"exercises":  []map[string]any{{"exerciseId": exerciseID, "sets": []map[string]any{{"type": "normal", "reps": 5}}}},
					"weekdays":   []int{1, 3},
					"rightSides": []map[string]any{},
				}),
				makeUpsertOp(t, EntityBodyWeight, bwID, map[string]any{
					"measuredAt": "2026-12-20T07:00:00.000Z",
					"weightG":    80000 + i,
				}),
			)
		}

		expectedCanonical := map[string]string{
			"profiles":         "UPDATE profiles SET display_name = $1, weight_unit = $2, private_by_default = $3, rev = $4, updated_at = $5 WHERE user_id = $6",
			"workouts":         "UPDATE workouts SET title = $1, notes = $2, started_at = $3, finished_at = $4, routine_id = $5, private = $6, rev = $7, updated_at = $8 WHERE id = $9",
			"exercise_entries": "UPDATE exercise_entries SET exercise_id = $1, position = $2, superset_group = $3, rest_seconds = $4, sides = $5, notes = $6, updated_at = $7 WHERE id = $8",
			"sets":             "UPDATE sets SET position = $1, type = $2, weight_g = $3, reps = $4, duration_s = $5, distance_m = $6, rpe = $7, completed_at = $8, pr_kinds = $9, side = $10, other_weight_g = $11, other_reps = $12, other_completed_at = $13, updated_at = $14 WHERE id = $15",
			"custom_exercises": "UPDATE custom_exercises SET name = $1, equipment = $2, primary_muscles = $3, secondary_muscles = $4, archived = $5, sides = $6, rev = $7, updated_at = $8 WHERE id = $9",
			"routine_folders":  "UPDATE routine_folders SET name = $1, position = $2, rev = $3, updated_at = $4 WHERE id = $5",
			"routines":         "UPDATE routines SET name = $1, folder_id = $2, position = $3, notes = $4, exercises = $5, weekdays = $6, right_sides = $7, rev = $8, updated_at = $9 WHERE id = $10",
			"body_weights":     "UPDATE body_weights SET measured_at = $1, weight_g = $2, rev = $3, updated_at = $4 WHERE id = $5",
		}
		isStaticStampSQL := func(sql string) bool {
			return sql == "UPDATE workouts SET rev = $1, updated_at = $2 WHERE id = $3" ||
				sql == "UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)" ||
				strings.HasPrefix(sql, "UPDATE custom_exercises ce SET friend_rev = $1")
		}

		for table, wantSQL := range expectedCanonical {
			dynamicSeen := make(map[string]int)
			for sql, count := range tracer.byTable[table] {
				if isStaticStampSQL(sql) {
					continue
				}
				dynamicSeen[sql] = count
			}
			if len(dynamicSeen) != 1 {
				t.Errorf("table %s: got %d distinct dynamic UPDATE SQL statements, want 1: %v", table, len(dynamicSeen), dynamicSeen)
			}
			if gotCount := dynamicSeen[wantSQL]; gotCount != updates {
				t.Errorf("table %s: expected %d executions of canonical SQL %q, got %d (seen=%v)", table, updates, wantSQL, gotCount, dynamicSeen)
			}

			var exactPrepCount int
			if err := pool.QueryRow(ctx,
				`SELECT count(*) FROM pg_prepared_statements WHERE statement = $1`,
				wantSQL).Scan(&exactPrepCount); err != nil {
				t.Fatalf("query exact prepared statement for %s: %v", table, err)
			}
			if exactPrepCount != 1 {
				t.Errorf("table %s: pg_prepared_statements count for canonical UPDATE = %d, want 1", table, exactPrepCount)
			}

			var totalPrepCount int
			if err := pool.QueryRow(ctx,
				`SELECT count(*) FROM pg_prepared_statements WHERE statement LIKE $1`,
				"UPDATE "+table+" SET %").Scan(&totalPrepCount); err != nil {
				t.Fatalf("query pg_prepared_statements for %s: %v", table, err)
			}
			wantTotalPrep := 1
			if table == "workouts" {
				// Includes the 2 static stamp UPDATEs (rev + friend_rev).
				wantTotalPrep = 3
			}
			if totalPrepCount != wantTotalPrep {
				t.Errorf("table %s: total UPDATE prepared statements = %d, want %d", table, totalPrepCount, wantTotalPrep)
			}
		}
	})

	t.Run("ExplicitNullClearsAndOmittedPreserves", func(t *testing.T) {
		// Clear half of the nullable fields with explicit null, omit the rest.
		pushMustApply(
			makeUpsertOp(t, EntityWorkout, workoutID, map[string]any{
				"notes":     nil,
				"routineId": nil,
				// finishedAt omitted -> must preserve non-null value
			}),
			makeUpsertOp(t, EntityExerciseEntry, entryID, map[string]any{
				"supersetGroup": nil,
				"sides":         nil,
				// restSeconds, notes omitted -> must preserve
			}),
			makeUpsertOp(t, EntitySet, setID, map[string]any{
				"weightG":          nil,
				"durationS":        nil,
				"rpe":              nil,
				"side":             nil,
				"otherReps":        nil,
				"otherCompletedAt": nil,
				// reps, distanceM, completedAt, otherWeightG omitted -> must preserve
			}),
			makeUpsertOp(t, EntityCustomExercise, customExID, map[string]any{
				"equipment": nil,
			}),
			makeUpsertOp(t, EntityRoutine, routineID, map[string]any{
				"folderId": nil,
				// notes omitted -> must preserve
			}),
		)

		// Verify workout.
		var wNotes *string
		var wFinishedAt *time.Time
		var wRoutineID *uuid.UUID
		if err := pool.QueryRow(ctx, `SELECT notes, finished_at, routine_id FROM workouts WHERE id = $1`, workoutID).
			Scan(&wNotes, &wFinishedAt, &wRoutineID); err != nil {
			t.Fatal(err)
		}
		if wNotes != nil || wRoutineID != nil || wFinishedAt == nil {
			t.Errorf("workout after partial null: notes=%v routineId=%v finishedAt=%v", wNotes, wRoutineID, wFinishedAt)
		}

		// Verify exercise_entry.
		var eSuperset, eRest, eSides *int32
		var eNotes *string
		if err := pool.QueryRow(ctx, `SELECT superset_group, rest_seconds, sides, notes FROM exercise_entries WHERE id = $1`, entryID).
			Scan(&eSuperset, &eRest, &eSides, &eNotes); err != nil {
			t.Fatal(err)
		}
		if eSuperset != nil || eSides != nil || eRest == nil || *eRest != 90 || eNotes == nil || *eNotes != "Updated entry note" {
			t.Errorf("entry after partial null: superset=%v rest=%v sides=%v notes=%v", eSuperset, eRest, eSides, eNotes)
		}

		// Verify set.
		var sWeightG, sReps, sDurationS, sDistanceM, sOtherWeightG, sOtherReps *int32
		var sRPE *float64
		var sCompletedAt, sOtherCompletedAt *time.Time
		var sSide *string
		if err := pool.QueryRow(ctx,
			`SELECT weight_g, reps, duration_s, distance_m, rpe, completed_at, side, other_weight_g, other_reps, other_completed_at FROM sets WHERE id = $1`,
			setID).Scan(&sWeightG, &sReps, &sDurationS, &sDistanceM, &sRPE, &sCompletedAt, &sSide, &sOtherWeightG, &sOtherReps, &sOtherCompletedAt); err != nil {
			t.Fatal(err)
		}
		if sWeightG != nil || sDurationS != nil || sRPE != nil || sSide != nil || sOtherReps != nil || sOtherCompletedAt != nil {
			t.Errorf("set expected cleared nulls: weightG=%v durationS=%v rpe=%v side=%v otherReps=%v otherCompletedAt=%v",
				sWeightG, sDurationS, sRPE, sSide, sOtherReps, sOtherCompletedAt)
		}
		if sReps == nil || *sReps != 5 || sDistanceM == nil || *sDistanceM != 50 || sCompletedAt == nil || sOtherWeightG == nil || *sOtherWeightG != 95000 {
			t.Errorf("set expected preserved non-nulls: reps=%v distanceM=%v completedAt=%v otherWeightG=%v",
				sReps, sDistanceM, sCompletedAt, sOtherWeightG)
		}

		// Verify custom_exercise.
		var ceEquipment *string
		if err := pool.QueryRow(ctx, `SELECT equipment FROM custom_exercises WHERE id = $1`, customExID).Scan(&ceEquipment); err != nil {
			t.Fatal(err)
		}
		if ceEquipment != nil {
			t.Errorf("custom_exercise equipment=%v, want nil", ceEquipment)
		}

		// Verify routine.
		var rtFolderID *uuid.UUID
		var rtNotes *string
		if err := pool.QueryRow(ctx, `SELECT folder_id, notes FROM routines WHERE id = $1`, routineID).Scan(&rtFolderID, &rtNotes); err != nil {
			t.Fatal(err)
		}
		if rtFolderID != nil || rtNotes == nil || *rtNotes != "Knee sleeves" {
			t.Errorf("routine after partial null: folderId=%v notes=%v", rtFolderID, rtNotes)
		}

		// Now clear the remaining nullable fields and verify they become NULL.
		pushMustApply(
			makeUpsertOp(t, EntityWorkout, workoutID, map[string]any{"finishedAt": nil}),
			makeUpsertOp(t, EntityExerciseEntry, entryID, map[string]any{"restSeconds": nil, "notes": nil}),
			makeUpsertOp(t, EntitySet, setID, map[string]any{
				"reps":         nil,
				"distanceM":    nil,
				"completedAt":  nil,
				"otherWeightG": nil,
			}),
			makeUpsertOp(t, EntityRoutine, routineID, map[string]any{"notes": nil}),
		)

		if err := pool.QueryRow(ctx, `SELECT finished_at FROM workouts WHERE id = $1`, workoutID).Scan(&wFinishedAt); err != nil {
			t.Fatal(err)
		}
		if wFinishedAt != nil {
			t.Errorf("workout finished_at=%v, want nil", wFinishedAt)
		}
		if err := pool.QueryRow(ctx, `SELECT rest_seconds, notes FROM exercise_entries WHERE id = $1`, entryID).Scan(&eRest, &eNotes); err != nil {
			t.Fatal(err)
		}
		if eRest != nil || eNotes != nil {
			t.Errorf("entry rest=%v notes=%v, want nil/nil", eRest, eNotes)
		}
		if err := pool.QueryRow(ctx,
			`SELECT reps, distance_m, completed_at, other_weight_g FROM sets WHERE id = $1`,
			setID).Scan(&sReps, &sDistanceM, &sCompletedAt, &sOtherWeightG); err != nil {
			t.Fatal(err)
		}
		if sReps != nil || sDistanceM != nil || sCompletedAt != nil || sOtherWeightG != nil {
			t.Errorf("set remaining nulls not cleared: reps=%v distanceM=%v completedAt=%v otherWeightG=%v",
				sReps, sDistanceM, sCompletedAt, sOtherWeightG)
		}
		if err := pool.QueryRow(ctx, `SELECT notes FROM routines WHERE id = $1`, routineID).Scan(&rtNotes); err != nil {
			t.Fatal(err)
		}
		if rtNotes != nil {
			t.Errorf("routine notes=%v, want nil", rtNotes)
		}
	})
}
