package perf

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// nsAppliedOp derives deterministic applied_ops op IDs for seeded history.
var nsAppliedOp = uuid.MustParse("9f2c4a7e-31d8-4b6a-8e05-6c1d2f7b9a30")

// appliedOpsWindow matches sync.AppliedOpsRetention: the purge keeps 90 days.
const appliedOpsWindow = 90 * 24 * time.Hour

// SeedOptions configures SeedDataset.
type SeedOptions struct {
	// PasswordHash is stored for every seeded user. Pass an argon2id PHC
	// string produced by accounts.Service so POST /v1/login works.
	PasswordHash string
	// DevicesPerUser is how many bearer tokens each user gets (default 2).
	DevicesPerUser int
}

// SeededUser is one dataset user with the bearer tokens SeedDataset created.
type SeededUser struct {
	ID       uuid.UUID
	Username string
	Tokens   []string
	// DeviceIDs lines up with Tokens.
	DeviceIDs []uuid.UUID
}

// SeedStats counts rows SeedDataset wrote per table.
type SeedStats struct {
	Rows     map[string]int64
	Duration time.Duration
}

// SeedDataset bulk-loads ds into a migrated, empty database with the COPY
// protocol, then runs ANALYZE so the planner sees realistic statistics.
// Everything except ANALYZE runs in one transaction.
func SeedDataset(ctx context.Context, pool *pgxpool.Pool, ds *Dataset, opts SeedOptions) ([]SeededUser, SeedStats, error) {
	start := time.Now()
	if opts.PasswordHash == "" {
		return nil, SeedStats{}, errors.New("seed: PasswordHash is required")
	}
	if opts.DevicesPerUser <= 0 {
		opts.DevicesPerUser = 2
	}
	stats := SeedStats{Rows: make(map[string]int64)}

	users := make([]SeededUser, len(ds.Users))
	var deviceRows [][]any
	now := time.Now().UTC()
	for i, u := range ds.Users {
		su := SeededUser{ID: u.ID, Username: u.Username}
		for d := range opts.DevicesPerUser {
			tok, err := newBenchToken()
			if err != nil {
				return nil, SeedStats{}, err
			}
			devID, err := uuid.NewV7()
			if err != nil {
				return nil, SeedStats{}, err
			}
			sum := sha256.Sum256([]byte(tok))
			platform := "android"
			if d%2 == 1 {
				platform = "ios"
			}
			// last_seen_at = now keeps Authenticate from writing on every request.
			deviceRows = append(deviceRows, []any{devID, u.ID, sum[:], fmt.Sprintf("Bench Device %d", d+1), platform, u.CreatedAt, now})
			su.Tokens = append(su.Tokens, tok)
			su.DeviceIDs = append(su.DeviceIDs, devID)
		}
		users[i] = su
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, SeedStats{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	copyRows := func(table string, cols []string, rows [][]any) error {
		n, err := tx.CopyFrom(ctx, pgx.Identifier{table}, cols, pgx.CopyFromRows(rows))
		if err != nil {
			return fmt.Errorf("copy %s: %w", table, err)
		}
		stats.Rows[table] += n
		return nil
	}

	// users. The bootstrap trigger inserts sync_state and profiles at rev 1;
	// delete those so the dataset's own rows (with real revs) replace them.
	userRows := make([][]any, len(ds.Users))
	userIDs := make([]uuid.UUID, len(ds.Users))
	for i, u := range ds.Users {
		userRows[i] = []any{u.ID, u.Username, opts.PasswordHash, u.CreatedAt}
		userIDs[i] = u.ID
	}
	if err := copyRows("users", []string{"id", "username", "password_hash", "created_at"}, userRows); err != nil {
		return nil, SeedStats{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM profiles WHERE user_id = ANY($1)`, userIDs); err != nil {
		return nil, SeedStats{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM sync_state WHERE user_id = ANY($1)`, userIDs); err != nil {
		return nil, SeedStats{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE server_meta SET epoch = $1 WHERE id = 1`, ds.ServerEpoch); err != nil {
		return nil, SeedStats{}, err
	}

	profileRows := make([][]any, len(ds.Users))
	for i, u := range ds.Users {
		profileRows[i] = []any{u.ID, u.DisplayName, u.WeightUnit, u.Rev, u.UpdatedAt}
	}
	if err := copyRows("profiles", []string{"user_id", "display_name", "weight_unit", "rev", "updated_at"}, profileRows); err != nil {
		return nil, SeedStats{}, err
	}

	syncRows := make([][]any, len(ds.SyncStates))
	for i, s := range ds.SyncStates {
		syncRows[i] = []any{s.UserID, s.Rev, s.Rev}
	}
	if err := copyRows("sync_state", []string{"user_id", "rev", "friend_rev"}, syncRows); err != nil {
		return nil, SeedStats{}, err
	}

	if err := copyRows("devices", []string{"id", "user_id", "token_hash", "name", "platform", "created_at", "last_seen_at"}, deviceRows); err != nil {
		return nil, SeedStats{}, err
	}

	friendRows := make([][]any, len(ds.Friendships))
	for i, f := range ds.Friendships {
		friendRows[i] = []any{f.UserID, f.FriendID, f.CreatedAt}
	}
	if err := copyRows("friendships", []string{"user_id", "friend_id", "created_at"}, friendRows); err != nil {
		return nil, SeedStats{}, err
	}

	ceRows := make([][]any, len(ds.CustomExercises))
	for i, c := range ds.CustomExercises {
		ceRows[i] = []any{c.ID, c.OwnerID, c.Rev, c.Rev, false, c.UpdatedAt, c.Name, c.Kind, c.Equipment, nonNilStrings(c.PrimaryMuscles), nonNilStrings(c.SecondaryMuscles), c.Archived, int32(c.Sides)} //nolint:gosec // G115: 1 or 2
	}
	if err := copyRows("custom_exercises", []string{"id", "owner_id", "rev", "friend_rev", "deleted", "updated_at", "name", "kind", "equipment", "primary_muscles", "secondary_muscles", "archived", "sides"}, ceRows); err != nil {
		return nil, SeedStats{}, err
	}

	folderRows := make([][]any, len(ds.RoutineFolders))
	for i, f := range ds.RoutineFolders {
		folderRows[i] = []any{f.ID, f.OwnerID, f.Rev, f.Deleted, f.UpdatedAt, f.Name, int32(f.Position)} //nolint:gosec // G115: small synthetic positions
	}
	if err := copyRows("routine_folders", []string{"id", "owner_id", "rev", "deleted", "updated_at", "name", "position"}, folderRows); err != nil {
		return nil, SeedStats{}, err
	}

	routineRows := make([][]any, len(ds.Routines))
	for i, r := range ds.Routines {
		ex := r.Exercises
		if ex == nil {
			ex = []RoutineExercise{}
		}
		exJSON, err := json.Marshal(ex)
		if err != nil {
			return nil, SeedStats{}, fmt.Errorf("marshal routine exercises: %w", err)
		}
		routineRows[i] = []any{r.ID, r.OwnerID, r.Rev, r.Deleted, r.UpdatedAt, r.Name, r.FolderID, int32(r.Position), r.Notes, json.RawMessage(exJSON), r.Weekdays} //nolint:gosec // G115: small synthetic positions
	}
	if err := copyRows("routines", []string{"id", "owner_id", "rev", "deleted", "updated_at", "name", "folder_id", "position", "notes", "exercises", "weekdays"}, routineRows); err != nil {
		return nil, SeedStats{}, err
	}

	bwRows := make([][]any, len(ds.BodyWeights))
	for i, b := range ds.BodyWeights {
		bwRows[i] = []any{b.ID, b.OwnerID, b.Rev, b.Deleted, b.UpdatedAt, b.MeasuredAt, int32(b.WeightG)} //nolint:gosec // G115: grams fit in int32
	}
	if err := copyRows("body_weights", []string{"id", "owner_id", "rev", "deleted", "updated_at", "measured_at", "weight_g"}, bwRows); err != nil {
		return nil, SeedStats{}, err
	}

	workoutRev := make(map[uuid.UUID]int64, len(ds.Workouts))
	workoutRows := make([][]any, len(ds.Workouts))
	for i, w := range ds.Workouts {
		workoutRev[w.ID] = w.Rev
		workoutRows[i] = []any{w.ID, w.OwnerID, w.Rev, w.Rev, w.Deleted, w.UpdatedAt, w.Title, w.Notes, w.StartedAt, w.FinishedAt, w.RoutineID, w.Source}
	}
	if err := copyRows("workouts", []string{"id", "owner_id", "rev", "friend_rev", "deleted", "updated_at", "title", "notes", "started_at", "finished_at", "routine_id", "source"}, workoutRows); err != nil {
		return nil, SeedStats{}, err
	}

	entryRows := make([][]any, len(ds.ExerciseEntries))
	for i, e := range ds.ExerciseEntries {
		entryRows[i] = []any{e.ID, e.OwnerID, e.WorkoutID, e.Deleted, e.UpdatedAt, e.ExerciseID, int32(e.Position), intPtr32(e.SupersetGroup), intPtr32(e.RestSeconds), intPtr32(e.Sides), e.Notes} //nolint:gosec // G115: small synthetic positions
	}
	if err := copyRows("exercise_entries", []string{"id", "owner_id", "workout_id", "deleted", "updated_at", "exercise_id", "position", "superset_group", "rest_seconds", "sides", "notes"}, entryRows); err != nil {
		return nil, SeedStats{}, err
	}

	setRows := make([][]any, len(ds.Sets))
	for i, s := range ds.Sets {
		setRows[i] = []any{
			s.ID, s.OwnerID, s.WorkoutID, s.EntryID, s.Deleted, s.UpdatedAt, int32(s.Position), s.Type, //nolint:gosec // G115: small synthetic positions
			intPtr32(s.WeightG), intPtr32(s.Reps), intPtr32(s.DurationS), intPtr32(s.DistanceM), s.RPE, s.CompletedAt, nonNilStrings(s.PRKinds),
		}
	}
	if err := copyRows("sets", []string{"id", "owner_id", "workout_id", "entry_id", "deleted", "updated_at", "position", "type", "weight_g", "reps", "duration_s", "distance_m", "rpe", "completed_at", "pr_kinds"}, setRows); err != nil {
		return nil, SeedStats{}, err
	}

	rxRows := make([][]any, len(ds.Reactions))
	for i, r := range ds.Reactions {
		rxRows[i] = []any{r.ID, r.OwnerID, r.TargetOwnerID, r.WorkoutID, r.SetID, r.Removed, r.Rev, r.UpdatedAt}
	}
	if err := copyRows("reactions", []string{"id", "owner_id", "target_owner_id", "workout_id", "set_id", "removed", "rev", "updated_at"}, rxRows); err != nil {
		return nil, SeedStats{}, err
	}

	if err := copyRows("applied_ops", []string{"user_id", "op_id", "status", "rev", "created_at"}, appliedOpsRows(ds, workoutRev)); err != nil {
		return nil, SeedStats{}, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, SeedStats{}, err
	}

	// ANALYZE can't run inside the COPY transaction's snapshot usefully, and
	// it needs committed rows to sample.
	if _, err := pool.Exec(ctx, `ANALYZE`); err != nil {
		return nil, SeedStats{}, fmt.Errorf("analyze: %w", err)
	}
	stats.Duration = time.Since(start)
	return users, stats, nil
}

// appliedOpsRows builds the applied_ops rows a server would hold after the
// 90-day purge: one row per op that touched the dataset in the last 90 days
// before ReferenceTime. A completed set counts twice (create, then complete).
func appliedOpsRows(ds *Dataset, workoutRev map[uuid.UUID]int64) [][]any {
	cutoff := ds.Config.ReferenceTime.Add(-appliedOpsWindow)
	var rows [][]any
	add := func(owner, id uuid.UUID, tag string, rev int64, at time.Time) {
		opID := uuid.NewSHA1(nsAppliedOp, []byte(tag+":"+id.String()))
		rows = append(rows, []any{owner, opID, "applied", rev, at})
	}
	for _, w := range ds.Workouts {
		if w.UpdatedAt.After(cutoff) {
			add(w.OwnerID, w.ID, "workout", w.Rev, w.UpdatedAt)
		}
	}
	for _, e := range ds.ExerciseEntries {
		if e.UpdatedAt.After(cutoff) {
			add(e.OwnerID, e.ID, "entry", workoutRev[e.WorkoutID], e.UpdatedAt)
		}
	}
	for _, s := range ds.Sets {
		if s.UpdatedAt.After(cutoff) {
			rev := workoutRev[s.WorkoutID]
			add(s.OwnerID, s.ID, "set", rev, s.UpdatedAt)
			if s.CompletedAt != nil {
				add(s.OwnerID, s.ID, "set-complete", rev, *s.CompletedAt)
			}
		}
	}
	for _, b := range ds.BodyWeights {
		if b.UpdatedAt.After(cutoff) {
			add(b.OwnerID, b.ID, "bodyWeight", b.Rev, b.UpdatedAt)
		}
	}
	for _, r := range ds.Reactions {
		if r.UpdatedAt.After(cutoff) {
			add(r.OwnerID, r.ID, "reaction", r.Rev, r.UpdatedAt)
		}
	}
	return rows
}

func newBenchToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

func intPtr32(p *int) *int32 {
	if p == nil {
		return nil
	}
	v := int32(*p) //nolint:gosec // G115: synthetic values fit in int32
	return &v
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}
