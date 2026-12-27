package perf

import (
	"bytes"
	"encoding/json"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// defaultDataset is the default 50k-set dataset, generated once and shared by
// every test that only reads it. One generation takes seconds under -race.
var defaultDataset = sync.OnceValue(func() *Dataset {
	return GenerateDataset(DefaultDatasetConfig())
})

func TestGenerateDatasetDeterminism(t *testing.T) {
	t.Parallel()
	cfg := DefaultDatasetConfig()
	cfg.Users = 2
	cfg.Years = 1
	cfg.WorkoutsPerWeek = 0.25
	a := GenerateDataset(cfg)
	b := GenerateDataset(cfg)

	ab, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	bb, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(ab, bb) {
		t.Fatal("same seed produced different datasets")
	}

	other := cfg
	other.Seed++
	c := GenerateDataset(other)
	if a.ServerEpoch == c.ServerEpoch || a.Users[0].ID == c.Users[0].ID {
		t.Fatal("different seeds produced identical IDs")
	}
}

func TestGenerateDatasetInvariants(t *testing.T) {
	t.Parallel()
	ds := defaultDataset()

	if len(ds.Users) != 5 {
		t.Fatalf("users = %d, want 5", len(ds.Users))
	}
	if len(ds.Sets) < 45000 || len(ds.Sets) > 55000 {
		t.Fatalf("sets = %d, want ~50,000 (45,000..55,000)", len(ds.Sets))
	}
	if len(ds.Workouts) < 2800 || len(ds.Workouts) > 3200 {
		t.Fatalf("workouts = %d, want ~3,000", len(ds.Workouts))
	}
	if len(ds.Friendships) != 5*4 {
		t.Fatalf("friendships = %d, want 20 directed rows", len(ds.Friendships))
	}
	if len(ds.CustomExercises) == 0 || len(ds.Routines) == 0 || len(ds.RoutineFolders) == 0 || len(ds.BodyWeights) == 0 || len(ds.Reactions) == 0 {
		t.Fatalf("expected non-empty entities: custom=%d routines=%d folders=%d bw=%d reactions=%d",
			len(ds.CustomExercises), len(ds.Routines), len(ds.RoutineFolders), len(ds.BodyWeights), len(ds.Reactions))
	}

	// Verify 3-year time span and in-progress + deleted workouts.
	var earliest, latest time.Time
	inProgress := 0
	deletedWorkouts := 0
	workoutsByID := make(map[uuid.UUID]WorkoutRecord, len(ds.Workouts))
	for i, w := range ds.Workouts {
		workoutsByID[w.ID] = w
		if i == 0 || w.StartedAt.Before(earliest) {
			earliest = w.StartedAt
		}
		if i == 0 || w.StartedAt.After(latest) {
			latest = w.StartedAt
		}
		if w.FinishedAt == nil {
			inProgress++
		}
		if w.Deleted {
			deletedWorkouts++
		}
		if w.Source != "app" && w.Source != "hevy" {
			t.Fatalf("invalid workout source %q", w.Source)
		}
	}
	if span := latest.Sub(earliest); span < 2*365*24*time.Hour {
		t.Fatalf("dataset span = %s, want ~3 years", span)
	}
	if inProgress != 5 {
		t.Fatalf("in-progress workouts = %d, want 5 (1 per user)", inProgress)
	}
	if deletedWorkouts == 0 {
		t.Fatal("expected some tombstoned workouts")
	}

	// Verify entry ownership and parent references.
	entriesByID := make(map[uuid.UUID]ExerciseEntryRecord, len(ds.ExerciseEntries))
	for _, e := range ds.ExerciseEntries {
		w, ok := workoutsByID[e.WorkoutID]
		if !ok {
			t.Fatalf("entry %s references missing workout %s", e.ID, e.WorkoutID)
		}
		if e.OwnerID != w.OwnerID {
			t.Fatalf("entry %s owner %s != workout owner %s", e.ID, e.OwnerID, w.OwnerID)
		}
		if e.Deleted != w.Deleted {
			t.Fatalf("entry %s deleted=%v != workout deleted=%v", e.ID, e.Deleted, w.Deleted)
		}
		entriesByID[e.ID] = e
	}

	// Verify set invariants, PR kinds, and valid field ranges.
	validSetTypes := []string{"normal", "warmup", "drop", "failure"}
	validPRKinds := []string{"weight", "reps", "volume", "oneRm", "duration", "distance"}
	setsByID := make(map[uuid.UUID]SetRecord, len(ds.Sets))
	prSetCount := 0
	for _, s := range ds.Sets {
		e, ok := entriesByID[s.EntryID]
		if !ok {
			t.Fatalf("set %s references missing entry %s", s.ID, s.EntryID)
		}
		if s.WorkoutID != e.WorkoutID || s.OwnerID != e.OwnerID {
			t.Fatalf("set %s parent mismatch", s.ID)
		}
		w := workoutsByID[s.WorkoutID]
		if s.CompletedAt != nil {
			if s.CompletedAt.Before(w.StartedAt) {
				t.Fatalf("set %s completedAt %s before workout startedAt %s", s.ID, s.CompletedAt, w.StartedAt)
			}
			if w.FinishedAt != nil && s.CompletedAt.After(*w.FinishedAt) {
				t.Fatalf("set %s completedAt %s after workout finishedAt %s", s.ID, s.CompletedAt, w.FinishedAt)
			}
			if w.Source == "hevy" && !s.CompletedAt.Equal(w.StartedAt) {
				t.Fatalf("hevy set %s completedAt %s != startedAt %s", s.ID, s.CompletedAt, w.StartedAt)
			}
		}
		if !slices.Contains(validSetTypes, s.Type) {
			t.Fatalf("invalid set type %q", s.Type)
		}
		if s.WeightG != nil && (*s.WeightG < -500000 || *s.WeightG > 1000000) {
			t.Fatalf("set weightG out of range: %d", *s.WeightG)
		}
		if s.Reps != nil && (*s.Reps < 0 || *s.Reps > 1000) {
			t.Fatalf("set reps out of range: %d", *s.Reps)
		}
		if s.RPE != nil && (*s.RPE < 1 || *s.RPE > 10) {
			t.Fatalf("set rpe out of range: %v", *s.RPE)
		}
		for _, k := range s.PRKinds {
			if !slices.Contains(validPRKinds, k) {
				t.Fatalf("invalid prKind %q", k)
			}
		}
		if len(s.PRKinds) > 0 {
			prSetCount++
		}
		setsByID[s.ID] = s
	}
	if prSetCount < 100 {
		t.Fatalf("too few PR sets: %d", prSetCount)
	}

	// Verify reactions follow docs/sync/data-model.md.
	friendPairs := make(map[[2]uuid.UUID]bool, len(ds.Friendships))
	for _, f := range ds.Friendships {
		friendPairs[[2]uuid.UUID{f.UserID, f.FriendID}] = true
	}
	removedReactions := 0
	for _, rx := range ds.Reactions {
		if rx.OwnerID == rx.TargetOwnerID {
			t.Fatalf("user reacted to own set: %s", rx.ID)
		}
		if !friendPairs[[2]uuid.UUID{rx.OwnerID, rx.TargetOwnerID}] {
			t.Fatalf("reaction between non-friends: %s -> %s", rx.OwnerID, rx.TargetOwnerID)
		}
		wantID := ReactionID(rx.OwnerID, rx.SetID)
		if rx.ID != wantID {
			t.Fatalf("reaction ID %s != uuidv5 %s", rx.ID, wantID)
		}
		s, ok := setsByID[rx.SetID]
		if !ok || s.Deleted || s.CompletedAt == nil || s.WorkoutID != rx.WorkoutID || s.OwnerID != rx.TargetOwnerID {
			t.Fatalf("reaction %s points to invalid set %s", rx.ID, rx.SetID)
		}
		if rx.Removed {
			removedReactions++
		}
	}
	if removedReactions == 0 {
		t.Fatal("expected some removed reactions")
	}

	// Verify sync_state tips match max rev per user and each user's live
	// in-progress workout sits at the tip rev.
	if len(ds.SyncStates) != len(ds.Users) {
		t.Fatalf("syncStates = %d, want %d", len(ds.SyncStates), len(ds.Users))
	}
	tipByUser := make(map[uuid.UUID]int64, len(ds.SyncStates))
	for _, st := range ds.SyncStates {
		if st.Rev <= 1 {
			t.Fatalf("user %s rev = %d, want > 1", st.UserID, st.Rev)
		}
		tipByUser[st.UserID] = st.Rev
	}
	for _, w := range ds.Workouts {
		if w.FinishedAt == nil && w.Rev != tipByUser[w.OwnerID] {
			t.Fatalf("in-progress workout %s rev=%d != tip=%d", w.ID, w.Rev, tipByUser[w.OwnerID])
		}
	}
}

func TestPushBatchesValidAndOrdered(t *testing.T) {
	t.Parallel()
	ds := defaultDataset()
	userID := ds.Users[0].ID

	batches, err := BuildPushBatches(userID, ds.PushOpsForUser(userID), MaxPushBatchOps, MaxPushBatchBytes)
	if err != nil {
		t.Fatalf("BuildPushBatches: %v", err)
	}
	if len(batches) < 50 {
		t.Fatalf("expected many batches for 3 years of data, got %d", len(batches))
	}

	// Verify determinism of push batch payloads.
	batches2, err := BuildPushBatches(userID, ds.PushOpsForUser(userID), MaxPushBatchOps, MaxPushBatchBytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(batches) != len(batches2) || !bytes.Equal(batches[0].Payload, batches2[0].Payload) {
		t.Fatal("push batch export is not deterministic")
	}

	forbiddenWireFields := []string{"ownerId", "updatedAt", "targetOwnerId", "deleted"}
	seenWorkouts := make(map[uuid.UUID]bool)
	seenEntries := make(map[uuid.UUID]bool)
	seenOpIDs := make(map[uuid.UUID]bool)

	for bi, batch := range batches {
		if len(batch.Ops) == 0 || len(batch.Ops) > MaxPushBatchOps {
			t.Fatalf("batch %d ops = %d, want 1..%d", bi, len(batch.Ops), MaxPushBatchOps)
		}
		if len(batch.Payload) > MaxPushBatchBytes {
			t.Fatalf("batch %d bytes = %d > %d", bi, len(batch.Payload), MaxPushBatchBytes)
		}

		var decoded struct {
			Ops []PushOp `json:"ops"`
		}
		if err := json.Unmarshal(batch.Payload, &decoded); err != nil {
			t.Fatalf("batch %d invalid JSON: %v", bi, err)
		}
		if len(decoded.Ops) != len(batch.Ops) {
			t.Fatalf("batch %d decoded %d ops, want %d", bi, len(decoded.Ops), len(batch.Ops))
		}

		for oi, op := range decoded.Ops {
			if op.OpID == uuid.Nil || op.OpID.Version() != 7 {
				t.Fatalf("batch %d op %d invalid opId %s (v%d)", bi, oi, op.OpID, op.OpID.Version())
			}
			if seenOpIDs[op.OpID] {
				t.Fatalf("duplicate opId %s", op.OpID)
			}
			seenOpIDs[op.OpID] = true

			switch op.Kind {
			case "delete":
				if op.Fields != nil {
					t.Fatalf("delete op %s/%s must omit fields", op.Entity, op.ID)
				}
			case "upsert":
				if op.Fields == nil {
					t.Fatalf("upsert op %s/%s missing fields", op.Entity, op.ID)
				}
				fb, _ := json.Marshal(op.Fields)
				if len(fb) > MaxOpFieldsBytes {
					t.Fatalf("op %s/%s fields %d bytes > %d", op.Entity, op.ID, len(fb), MaxOpFieldsBytes)
				}
				for _, bad := range forbiddenWireFields {
					if _, exists := op.Fields[bad]; exists {
						t.Fatalf("op %s/%s contains forbidden wire field %q", op.Entity, op.ID, bad)
					}
				}
			default:
				t.Fatalf("unexpected op kind %q", op.Kind)
			}

			// Verify parent-before-child ordering required by docs/sync/server.md.
			switch op.Entity {
			case "workout":
				if op.Kind == "upsert" {
					seenWorkouts[op.ID] = true
				}
			case "exerciseEntry":
				wid, err := uuid.Parse(op.Fields["workoutId"].(string))
				if err != nil || !seenWorkouts[wid] {
					t.Fatalf("exerciseEntry %s appeared before parent workout %v", op.ID, op.Fields["workoutId"])
				}
				seenEntries[op.ID] = true
			case "set":
				wid, err := uuid.Parse(op.Fields["workoutId"].(string))
				eid, err2 := uuid.Parse(op.Fields["entryId"].(string))
				if err != nil || err2 != nil || !seenWorkouts[wid] || !seenEntries[eid] {
					t.Fatalf("set %s appeared before parent workout/entry", op.ID)
				}
			}
		}
	}

	// Verify small steady-state set-log batch helper.
	var targetWorkout WorkoutRecord
	for _, w := range ds.Workouts {
		if w.OwnerID == userID && !w.Deleted {
			targetWorkout = w
			break
		}
	}
	var targetEntry ExerciseEntryRecord
	for _, e := range ds.ExerciseEntries {
		if e.WorkoutID == targetWorkout.ID {
			targetEntry = e
			break
		}
	}
	setBatch, err := ds.BuildSetLogBatch(userID, targetWorkout.ID, targetEntry.ID, 5, 42)
	if err != nil {
		t.Fatalf("BuildSetLogBatch: %v", err)
	}
	if len(setBatch.Ops) != 5 || len(setBatch.Payload) > MaxPushBatchBytes {
		t.Fatalf("unexpected setBatch: ops=%d bytes=%d", len(setBatch.Ops), len(setBatch.Payload))
	}
}

func TestPushOpsCrossUserOrder(t *testing.T) {
	t.Parallel()
	// Use a small 2-user, 1-year config to keep the full replay validation fast under -race.
	cfg := DefaultDatasetConfig()
	cfg.Users = 2
	cfg.Years = 1
	cfg.WorkoutsPerWeek = 1.0
	ds := GenerateDataset(cfg)

	var batches []EncodedPushBatch
	for _, u := range ds.Users {
		b, err := BuildPushBatches(u.ID, ds.EntityPushOpsForUser(u.ID), MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil {
			t.Fatalf("entity batches for %s: %v", u.Username, err)
		}
		batches = append(batches, b...)
	}
	for _, u := range ds.Users {
		b, err := BuildPushBatches(u.ID, ds.ReactionPushOpsForUser(u.ID), MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil {
			t.Fatalf("reaction batches for %s: %v", u.Username, err)
		}
		batches = append(batches, b...)
	}
	if len(batches) == 0 {
		t.Fatal("expected non-empty replay batches")
	}

	seenSets := make(map[uuid.UUID]bool)
	seenWorkouts := make(map[uuid.UUID]bool)
	seenReactionPhase := false
	reactionsChecked := 0

	for bi, b := range batches {
		for _, op := range b.Ops {
			switch op.Entity {
			case "workout":
				if seenReactionPhase {
					t.Fatalf("batch %d: workout appeared after reactions started", bi)
				}
				if op.Kind == "upsert" {
					seenWorkouts[op.ID] = true
				}
			case "set":
				if seenReactionPhase {
					t.Fatalf("batch %d: set appeared after reactions started", bi)
				}
				if op.Kind == "upsert" {
					seenSets[op.ID] = true
				}
			case "reaction":
				seenReactionPhase = true
				reactionsChecked++
				wid := op.Fields["workoutId"].(uuid.UUID)
				sid := op.Fields["setId"].(uuid.UUID)
				if !seenWorkouts[wid] || !seenSets[sid] {
					t.Fatalf("reaction %s referenced workout %s / set %s before it was pushed", op.ID, wid, sid)
				}
			}
		}
	}
	if reactionsChecked == 0 {
		t.Fatal("expected at least one reaction in replay batches")
	}
}

func TestBuildPushBatchesLimitsAndSplits(t *testing.T) {
	t.Parallel()
	uid := uuid.New()
	makeOp := func(noteLen int) PushOp {
		note := make([]byte, noteLen)
		for i := range note {
			note[i] = 'a'
		}
		return PushOp{
			OpID:   uuid.New(),
			Entity: "workout",
			ID:     uuid.New(),
			Kind:   "upsert",
			Fields: map[string]any{
				"title":     "Split test",
				"notes":     string(note),
				"startedAt": "2026-12-15T10:00:00.000Z",
				"source":    "app",
			},
		}
	}

	// Byte-boundary split: 10 ops of ~500 bytes each with maxBytes=1200 must
	// split into multiple batches, all <= 1200 bytes.
	ops := make([]PushOp, 10)
	for i := range ops {
		ops[i] = makeOp(400)
	}
	batches, err := BuildPushBatches(uid, ops, 200, 1200)
	if err != nil {
		t.Fatalf("BuildPushBatches byte split: %v", err)
	}
	if len(batches) < 4 {
		t.Fatalf("expected byte-boundary split into >= 4 batches, got %d", len(batches))
	}
	for i, b := range batches {
		if len(b.Payload) > 1200 {
			t.Fatalf("batch %d exceeded 1200 bytes: %d", i, len(b.Payload))
		}
	}

	// Oversized fields (> 16 KiB) must be rejected.
	if _, err := BuildPushBatches(uid, []PushOp{makeOp(MaxOpFieldsBytes + 1)}, MaxPushBatchOps, MaxPushBatchBytes); err == nil {
		t.Fatal("expected error for op fields exceeding 16 KiB")
	}

	// Caller-supplied limits above protocol maxima must be rejected.
	if _, err := BuildPushBatches(uid, ops[:1], MaxPushBatchOps+1, MaxPushBatchBytes); err == nil {
		t.Fatal("expected error for maxOps > MaxPushBatchOps")
	}
	if _, err := BuildPushBatches(uid, ops[:1], MaxPushBatchOps, MaxPushBatchBytes+1); err == nil {
		t.Fatal("expected error for maxBytes > MaxPushBatchBytes")
	}
}
