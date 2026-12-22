package perf

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"time"

	"github.com/google/uuid"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// Push batch limits from docs/sync/push-pull.md.
const (
	MaxPushBatchOps   = 200
	MaxPushBatchBytes = 256 * 1024
	MaxOpFieldsBytes  = 16 * 1024
)

// Fixed UUID namespaces for deterministic library exercise and Hevy import
// IDs. Replace with protocol constants once packages/protocol defines
// them.
var (
	NSLibrary = uuid.MustParse("6ba7b810-9dad-11d1-80b4-00c04fd430c8")
	NSHevy    = uuid.MustParse("2d5e9c7a-4b18-4f63-a910-8e3c6b5d4a11")
)

const wireTimeLayout = "2006-01-02T15:04:05.000Z"

// DatasetConfig controls deterministic multi-year synthetic workout generation.
type DatasetConfig struct {
	// Seed initializes the PRNG. Identical configs produce identical datasets.
	Seed uint64
	// Users is the number of accounts in the friend group (default 5).
	Users int
	// Years is the history horizon (default 3).
	Years int
	// WorkoutsPerWeek controls session frequency per user (default 3.85,
	// yielding ~600 workouts/user and ~50,000 sets across 5 users over 3 years).
	WorkoutsPerWeek float64
	// ReferenceTime anchors timestamps so runs on different dates stay identical.
	ReferenceTime time.Time
}

// DefaultDatasetConfig returns the 5-user, 3-year (~50,000 sets) config
// specified in docs/sync/server.md.
func DefaultDatasetConfig() DatasetConfig {
	return DatasetConfig{
		Seed:            20261215,
		Users:           5,
		Years:           3,
		WorkoutsPerWeek: 3.85,
		ReferenceTime:   time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC),
	}
}

// Dataset holds structured Go records matching docs/sync/server.md and
// docs/sync/data-model.md. Records are ready for bulk Postgres seeding or
// conversion into POST /v1/sync/push JSON batches.
type Dataset struct {
	Config          DatasetConfig
	ServerEpoch     uuid.UUID
	Users           []DatasetUser
	SyncStates      []SyncStateRecord
	Friendships     []FriendshipRecord
	CustomExercises []CustomExerciseRecord
	RoutineFolders  []RoutineFolderRecord
	Routines        []RoutineRecord
	BodyWeights     []BodyWeightRecord
	Workouts        []WorkoutRecord
	ExerciseEntries []ExerciseEntryRecord
	Sets            []SetRecord
	Reactions       []ReactionRecord

	// Internal deterministic seed for generating opIds on push batch export.
	opSeed uint64
}

// DatasetUser represents a user and their profile row.
type DatasetUser struct {
	ID          uuid.UUID `json:"id"`
	Username    string    `json:"username"`
	DisplayName string    `json:"displayName"`
	WeightUnit  string    `json:"weightUnit"`
	Rev         int64     `json:"rev"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// SyncStateRecord mirrors sync_state(user_id, rev).
type SyncStateRecord struct {
	UserID uuid.UUID `json:"userId"`
	Rev    int64     `json:"rev"`
}

// FriendshipRecord mirrors friendships(user_id, friend_id, created_at).
// Each mutual friendship produces two directed rows.
type FriendshipRecord struct {
	UserID    uuid.UUID `json:"userId"`
	FriendID  uuid.UUID `json:"friendId"`
	CreatedAt time.Time `json:"createdAt"`
}

// CustomExerciseRecord mirrors custom_exercises.
type CustomExerciseRecord struct {
	ID               uuid.UUID `json:"id"`
	OwnerID          uuid.UUID `json:"ownerId"`
	Rev              int64     `json:"rev"`
	UpdatedAt        time.Time `json:"updatedAt"`
	Name             string    `json:"name"`
	Kind             string    `json:"kind"`
	Equipment        *string   `json:"equipment"`
	PrimaryMuscles   []string  `json:"primaryMuscles"`
	SecondaryMuscles []string  `json:"secondaryMuscles"`
	Archived         bool      `json:"archived"`
	Sides            int       `json:"sides"`
}

// RoutineFolderRecord mirrors routine_folders.
type RoutineFolderRecord struct {
	ID        uuid.UUID `json:"id"`
	OwnerID   uuid.UUID `json:"ownerId"`
	Rev       int64     `json:"rev"`
	Deleted   bool      `json:"deleted"`
	UpdatedAt time.Time `json:"updatedAt"`
	Name      string    `json:"name"`
	Position  int       `json:"position"`
}

// RoutineSet is one planned set inside routines.exercises.
type RoutineSet struct {
	Type      string `json:"type"`
	WeightG   *int   `json:"weightG"`
	Reps      *int   `json:"reps"`
	DurationS *int   `json:"durationS"`
	DistanceM *int   `json:"distanceM"`
}

// RoutineExercise is one exercise entry inside routines.exercises.
type RoutineExercise struct {
	ExerciseID    uuid.UUID    `json:"exerciseId"`
	SupersetGroup *int         `json:"supersetGroup"`
	RestSeconds   *int         `json:"restSeconds"`
	Notes         *string      `json:"notes"`
	Sets          []RoutineSet `json:"sets"`
}

// RoutineRecord mirrors routines.
type RoutineRecord struct {
	ID        uuid.UUID         `json:"id"`
	OwnerID   uuid.UUID         `json:"ownerId"`
	Rev       int64             `json:"rev"`
	Deleted   bool              `json:"deleted"`
	UpdatedAt time.Time         `json:"updatedAt"`
	Name      string            `json:"name"`
	FolderID  *uuid.UUID        `json:"folderId"`
	Position  int               `json:"position"`
	Notes     *string           `json:"notes"`
	Exercises []RoutineExercise `json:"exercises"`
	Weekdays  []int32           `json:"weekdays"`
}

// BodyWeightRecord mirrors body_weights.
type BodyWeightRecord struct {
	ID         uuid.UUID `json:"id"`
	OwnerID    uuid.UUID `json:"ownerId"`
	Rev        int64     `json:"rev"`
	Deleted    bool      `json:"deleted"`
	UpdatedAt  time.Time `json:"updatedAt"`
	MeasuredAt time.Time `json:"measuredAt"`
	WeightG    int       `json:"weightG"`
}

// WorkoutRecord mirrors workouts.
type WorkoutRecord struct {
	ID         uuid.UUID  `json:"id"`
	OwnerID    uuid.UUID  `json:"ownerId"`
	Rev        int64      `json:"rev"`
	Deleted    bool       `json:"deleted"`
	UpdatedAt  time.Time  `json:"updatedAt"`
	Title      string     `json:"title"`
	Notes      *string    `json:"notes"`
	StartedAt  time.Time  `json:"startedAt"`
	FinishedAt *time.Time `json:"finishedAt"`
	RoutineID  *uuid.UUID `json:"routineId"`
	Source     string     `json:"source"`
}

// ExerciseEntryRecord mirrors exercise_entries.
type ExerciseEntryRecord struct {
	ID            uuid.UUID `json:"id"`
	OwnerID       uuid.UUID `json:"ownerId"`
	WorkoutID     uuid.UUID `json:"workoutId"`
	Deleted       bool      `json:"deleted"`
	UpdatedAt     time.Time `json:"updatedAt"`
	ExerciseID    uuid.UUID `json:"exerciseId"`
	Position      int       `json:"position"`
	SupersetGroup *int      `json:"supersetGroup"`
	RestSeconds   *int      `json:"restSeconds"`
	Sides         *int      `json:"sides"`
	Notes         *string   `json:"notes"`
}

// SetRecord mirrors sets.
type SetRecord struct {
	ID          uuid.UUID  `json:"id"`
	OwnerID     uuid.UUID  `json:"ownerId"`
	WorkoutID   uuid.UUID  `json:"workoutId"`
	EntryID     uuid.UUID  `json:"entryId"`
	Deleted     bool       `json:"deleted"`
	UpdatedAt   time.Time  `json:"updatedAt"`
	Position    int        `json:"position"`
	Type        string     `json:"type"`
	WeightG     *int       `json:"weightG"`
	Reps        *int       `json:"reps"`
	DurationS   *int       `json:"durationS"`
	DistanceM   *int       `json:"distanceM"`
	RPE         *float64   `json:"rpe"`
	CompletedAt *time.Time `json:"completedAt"`
	PRKinds     []string   `json:"prKinds"`
}

// ReactionRecord mirrors reactions.
type ReactionRecord struct {
	ID            uuid.UUID `json:"id"`
	OwnerID       uuid.UUID `json:"ownerId"`
	TargetOwnerID uuid.UUID `json:"targetOwnerId"`
	WorkoutID     uuid.UUID `json:"workoutId"`
	SetID         uuid.UUID `json:"setId"`
	Removed       bool      `json:"removed"`
	Rev           int64     `json:"rev"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// PushOp matches a single operation in POST /v1/sync/push.
type PushOp struct {
	OpID   uuid.UUID      `json:"opId"`
	Entity string         `json:"entity"`
	ID     uuid.UUID      `json:"id"`
	Kind   string         `json:"kind"`
	Fields map[string]any `json:"fields,omitempty"`
}

// PushRequest is the JSON request body for POST /v1/sync/push.
type PushRequest struct {
	Ops []PushOp `json:"ops"`
}

// EncodedPushBatch is a validated POST /v1/sync/push payload ready to send.
type EncodedPushBatch struct {
	UserID  uuid.UUID
	Ops     []PushOp
	Payload []byte
}

// ReactionID computes the deterministic UUIDv5 reaction ID specified in
// docs/sync/data-model.md: uuidv5(NS_REACTION, reactorUserId + ":" + setId).
func ReactionID(reactorUserID, setID uuid.UUID) uuid.UUID {
	return syncsvc.SetReactionID(reactorUserID, setID)
}

type exerciseTemplate struct {
	id           uuid.UUID
	name         string
	kind         string
	equipment    string
	primary      []string
	secondary    []string
	baseWeightG  int
	baseReps     int
	baseDuration int
	baseDistance int
	warmup       bool
}

var libraryTemplates = []exerciseTemplate{
	{name: "Barbell Bench Press", kind: "weightReps", equipment: "barbell", primary: []string{"chest"}, secondary: []string{"triceps", "shoulders"}, baseWeightG: 70000, baseReps: 8, warmup: true},
	{name: "Incline Dumbbell Press", kind: "weightReps", equipment: "dumbbell", primary: []string{"chest"}, secondary: []string{"shoulders", "triceps"}, baseWeightG: 26000, baseReps: 10},
	{name: "Overhead Press", kind: "weightReps", equipment: "barbell", primary: []string{"shoulders"}, secondary: []string{"triceps"}, baseWeightG: 45000, baseReps: 6, warmup: true},
	{name: "Cable Lateral Raise", kind: "weightReps", equipment: "cable", primary: []string{"shoulders"}, secondary: []string{}, baseWeightG: 10000, baseReps: 15},
	{name: "Triceps Rope Pushdown", kind: "weightReps", equipment: "cable", primary: []string{"triceps"}, secondary: []string{}, baseWeightG: 22500, baseReps: 12},
	{name: "Back Squat", kind: "weightReps", equipment: "barbell", primary: []string{"quadriceps", "glutes"}, secondary: []string{"hamstrings"}, baseWeightG: 95000, baseReps: 5, warmup: true},
	{name: "Romanian Deadlift", kind: "weightReps", equipment: "barbell", primary: []string{"hamstrings", "glutes"}, secondary: []string{"lower_back"}, baseWeightG: 85000, baseReps: 8, warmup: true},
	{name: "Leg Press", kind: "weightReps", equipment: "machine", primary: []string{"quadriceps"}, secondary: []string{"glutes"}, baseWeightG: 160000, baseReps: 10},
	{name: "Seated Leg Curl", kind: "weightReps", equipment: "machine", primary: []string{"hamstrings"}, secondary: []string{}, baseWeightG: 45000, baseReps: 12},
	{name: "Standing Calf Raise", kind: "weightReps", equipment: "machine", primary: []string{"calves"}, secondary: []string{}, baseWeightG: 60000, baseReps: 15},
	{name: "Conventional Deadlift", kind: "weightReps", equipment: "barbell", primary: []string{"hamstrings", "lower_back"}, secondary: []string{"glutes", "lats"}, baseWeightG: 120000, baseReps: 5, warmup: true},
	{name: "Barbell Row", kind: "weightReps", equipment: "barbell", primary: []string{"lats", "middle_back"}, secondary: []string{"biceps"}, baseWeightG: 65000, baseReps: 8, warmup: true},
	{name: "Lat Pulldown", kind: "weightReps", equipment: "cable", primary: []string{"lats"}, secondary: []string{"biceps"}, baseWeightG: 55000, baseReps: 10},
	{name: "Face Pull", kind: "weightReps", equipment: "cable", primary: []string{"shoulders"}, secondary: []string{"middle_back"}, baseWeightG: 18000, baseReps: 15},
	{name: "EZ-Bar Curl", kind: "weightReps", equipment: "ez_bar", primary: []string{"biceps"}, secondary: []string{"forearms"}, baseWeightG: 30000, baseReps: 10},
	{name: "Weighted Pull-Up", kind: "weightedBodyweight", equipment: "pull_up_bar", primary: []string{"lats"}, secondary: []string{"biceps"}, baseWeightG: 10000, baseReps: 8},
	{name: "Weighted Dip", kind: "weightedBodyweight", equipment: "dip_bars", primary: []string{"chest", "triceps"}, secondary: []string{"shoulders"}, baseWeightG: 12500, baseReps: 8},
	{name: "Assisted Pull-Up", kind: "assistedBodyweight", equipment: "machine", primary: []string{"lats"}, secondary: []string{"biceps"}, baseWeightG: -15000, baseReps: 10},
	{name: "Push-Up", kind: "repsOnly", equipment: "bodyweight", primary: []string{"chest"}, secondary: []string{"triceps"}, baseReps: 20},
	{name: "Hanging Leg Raise", kind: "repsOnly", equipment: "pull_up_bar", primary: []string{"abdominals"}, secondary: []string{}, baseReps: 12},
	{name: "Plank", kind: "duration", equipment: "bodyweight", primary: []string{"abdominals"}, secondary: []string{}, baseDuration: 60},
	{name: "Farmer Carry", kind: "weightDuration", equipment: "dumbbell", primary: []string{"forearms", "traps"}, secondary: []string{"abdominals"}, baseWeightG: 32000, baseDuration: 45},
	{name: "Treadmill Run", kind: "distanceDuration", equipment: "treadmill", primary: []string{"quadriceps", "calves"}, secondary: []string{"hamstrings"}, baseDuration: 1200, baseDistance: 3200},
	{name: "Rowing Machine", kind: "distanceDuration", equipment: "ergometer", primary: []string{"lats", "quadriceps"}, secondary: []string{"hamstrings"}, baseDuration: 600, baseDistance: 2000},
}

var defaultUserProfiles = []struct {
	username    string
	displayName string
	weightUnit  string
	baseBW      int // grams
	strengthMul float64
}{
	{"sam", "Sam", "kg", 78500, 1.05},
	{"ria", "Ria", "kg", 62000, 0.78},
	{"kai", "Kai", "lb", 86000, 1.18},
	{"maya", "Maya", "kg", 67500, 0.88},
	{"dev", "Dev", "lb", 81000, 1.00},
}

// GenerateDataset builds a deterministic synthetic dataset matching
// docs/sync/data-model.md and docs/sync/server.md.
func GenerateDataset(cfg DatasetConfig) *Dataset {
	defaults := DefaultDatasetConfig()
	if cfg.Seed == 0 {
		cfg.Seed = defaults.Seed
	}
	if cfg.Users <= 0 {
		cfg.Users = defaults.Users
	}
	if cfg.Years <= 0 {
		cfg.Years = defaults.Years
	}
	if cfg.WorkoutsPerWeek <= 0 {
		cfg.WorkoutsPerWeek = defaults.WorkoutsPerWeek
	}
	if cfg.ReferenceTime.IsZero() {
		cfg.ReferenceTime = defaults.ReferenceTime
	}
	cfg.ReferenceTime = cfg.ReferenceTime.UTC()

	rng := rand.New(rand.NewPCG(cfg.Seed, cfg.Seed^0x9e3779b97f4a7c15)) //nolint:gosec // G404: deterministic synthetic test data, not security randomness

	// Precompute deterministic UUIDv5 IDs for the exercise library.
	lib := make([]exerciseTemplate, len(libraryTemplates))
	for i, ex := range libraryTemplates {
		ex.id = uuid.NewSHA1(NSLibrary, []byte("lib:"+ex.name))
		lib[i] = ex
	}

	historyStart := cfg.ReferenceTime.AddDate(-cfg.Years, 0, 0)
	ds := &Dataset{
		Config:      cfg,
		ServerEpoch: deterministicUUIDv7(rng, historyStart),
		opSeed:      cfg.Seed ^ 0x517cc1b727220a95,
	}

	userRevs := make(map[uuid.UUID]int64, cfg.Users)
	nextRev := func(uid uuid.UUID) int64 {
		userRevs[uid]++
		return userRevs[uid]
	}

	// 1. Users and initial profile rev = 1 (matching docs/sync/server.md).
	ds.Users = make([]DatasetUser, 0, cfg.Users)
	userStrength := make(map[uuid.UUID]float64, cfg.Users)
	userBaseBW := make(map[uuid.UUID]int, cfg.Users)

	for i := range cfg.Users {
		var username, displayName, unit string
		var baseBW int
		var strength float64
		if i < len(defaultUserProfiles) {
			p := defaultUserProfiles[i]
			username, displayName, unit, baseBW, strength = p.username, p.displayName, p.weightUnit, p.baseBW, p.strengthMul
		} else {
			username = fmt.Sprintf("lifter_%02d", i+1)
			displayName = fmt.Sprintf("Lifter %d", i+1)
			unit = "kg"
			if i%2 == 1 {
				unit = "lb"
			}
			baseBW = 65000 + rng.IntN(25000)
			strength = 0.8 + rng.Float64()*0.4
		}
		createdAt := historyStart.Add(time.Duration(i) * 2 * time.Hour)
		uid := deterministicUUIDv7(rng, createdAt)
		rev := nextRev(uid) // rev 1
		ds.Users = append(ds.Users, DatasetUser{
			ID:          uid,
			Username:    username,
			DisplayName: displayName,
			WeightUnit:  unit,
			Rev:         rev,
			CreatedAt:   createdAt,
			UpdatedAt:   createdAt,
		})
		userStrength[uid] = strength
		userBaseBW[uid] = baseBW
	}

	// 2. Mutual friendships across the friend group (two rows per pair).
	friendSince := historyStart.Add(24 * time.Hour)
	for i := range ds.Users {
		for j := i + 1; j < len(ds.Users); j++ {
			ts := friendSince.Add(time.Duration(i*10+j) * time.Hour)
			ds.Friendships = append(ds.Friendships,
				FriendshipRecord{UserID: ds.Users[i].ID, FriendID: ds.Users[j].ID, CreatedAt: ts},
				FriendshipRecord{UserID: ds.Users[j].ID, FriendID: ds.Users[i].ID, CreatedAt: ts},
			)
		}
	}

	// Per-user workout split definitions referencing library + custom exercises.
	splitTitles := []string{"Push", "Pull", "Legs", "Upper", "Lower"}
	splitIndices := [][]int{
		{0, 1, 2, 3, 4},      // Push
		{10, 11, 12, 13, 14}, // Pull
		{5, 6, 7, 8, 9},      // Legs
		{0, 11, 15, 16, 19},  // Upper
		{5, 6, 17, 20, 22},   // Lower + conditioning
	}

	totalWeeks := cfg.Years * 52
	workoutsPerUser := int(math.Round(cfg.WorkoutsPerWeek * float64(totalWeeks)))
	if workoutsPerUser < 1 {
		workoutsPerUser = 1
	}

	// Pre-allocate approximate slices for fast generation.
	ds.Workouts = make([]WorkoutRecord, 0, cfg.Users*(workoutsPerUser+1))
	ds.ExerciseEntries = make([]ExerciseEntryRecord, 0, cfg.Users*(workoutsPerUser+1)*5)
	ds.Sets = make([]SetRecord, 0, cfg.Users*(workoutsPerUser+1)*17)

	// Track PR sets per user so friends can react to completed PR sets.
	type prCandidate struct {
		ownerID   uuid.UUID
		workoutID uuid.UUID
		setID     uuid.UUID
		at        time.Time
	}
	prCandidates := make(map[uuid.UUID][]prCandidate, cfg.Users)

	for uIdx, u := range ds.Users {
		// 3. Custom exercises (5 per user, 1 archived).
		userCustom := make([]exerciseTemplate, 0, 5)
		customSpecs := []struct {
			name      string
			kind      string
			equipment string
			primary   []string
			secondary []string
			baseW     int
			baseR     int
			baseDur   int
		}{
			{"Swiss Bar Bench", "weightReps", "specialty_bar", []string{"chest"}, []string{"triceps"}, 62500, 8, 0},
			{"Tempo Split Squat", "weightReps", "dumbbell", []string{"quadriceps", "glutes"}, []string{"hamstrings"}, 22000, 10, 0},
			{"Chest-Supported Row", "weightReps", "machine", []string{"middle_back", "lats"}, []string{"biceps"}, 50000, 10, 0},
			{"Dead Hang", "duration", "pull_up_bar", []string{"forearms"}, []string{"lats"}, 0, 0, 50},
			{"Sandbag Carry", "weightDuration", "other", []string{"abdominals", "forearms"}, []string{"glutes"}, 45000, 0, 40},
		}
		for ci, cs := range customSpecs {
			ts := u.CreatedAt.Add(time.Duration(ci+1) * 12 * time.Hour)
			id := deterministicUUIDv7(rng, ts)
			eq := cs.equipment
			archived := ci == len(customSpecs)-1
			ds.CustomExercises = append(ds.CustomExercises, CustomExerciseRecord{
				ID:               id,
				OwnerID:          u.ID,
				Rev:              nextRev(u.ID),
				UpdatedAt:        ts,
				Name:             fmt.Sprintf("%s (%s)", cs.name, u.DisplayName),
				Kind:             cs.kind,
				Equipment:        &eq,
				PrimaryMuscles:   cs.primary,
				SecondaryMuscles: cs.secondary,
				Archived:         archived,
				Sides:            1,
			})
			userCustom = append(userCustom, exerciseTemplate{
				id:           id,
				name:         cs.name,
				kind:         cs.kind,
				equipment:    cs.equipment,
				primary:      cs.primary,
				secondary:    cs.secondary,
				baseWeightG:  cs.baseW,
				baseReps:     cs.baseR,
				baseDuration: cs.baseDur,
			})
		}

		// 4. Routine folders (2 active + 1 deleted tombstone per user).
		folderIDs := make([]uuid.UUID, 0, 2)
		folderNames := []string{"Main Split", "Travel & Quick", "Old Block"}
		for fi, name := range folderNames {
			ts := u.CreatedAt.Add(time.Duration(fi+1) * 24 * time.Hour)
			fid := deterministicUUIDv7(rng, ts)
			deleted := fi == 2
			ds.RoutineFolders = append(ds.RoutineFolders, RoutineFolderRecord{
				ID:        fid,
				OwnerID:   u.ID,
				Rev:       nextRev(u.ID),
				Deleted:   deleted,
				UpdatedAt: ts,
				Name:      name,
				Position:  fi,
			})
			if !deleted {
				folderIDs = append(folderIDs, fid)
			}
		}

		// 5. Routines (5 active split routines per user).
		routineIDs := make([]uuid.UUID, 0, len(splitTitles))
		for ri, title := range splitTitles {
			ts := u.CreatedAt.Add(time.Duration(ri+4) * 24 * time.Hour)
			rid := deterministicUUIDv7(rng, ts)
			fid := folderIDs[ri%len(folderIDs)]
			note := fmt.Sprintf("Standard %s session", title)
			exs := make([]RoutineExercise, 0, len(splitIndices[ri]))
			for ei, libIdx := range splitIndices[ri] {
				tmpl := lib[libIdx]
				rest := 90
				if tmpl.warmup {
					rest = 150
				}
				var superset *int
				if ei >= 3 {
					g := 1
					superset = &g
				}
				rSets := make([]RoutineSet, 0, 4)
				if tmpl.warmup {
					w := roundTo2500g(int(float64(tmpl.baseWeightG) * userStrength[u.ID] * 0.6))
					reps := tmpl.baseReps + 2
					rSets = append(rSets, RoutineSet{Type: "warmup", WeightG: &w, Reps: &reps})
				}
				for range 3 {
					rSets = append(rSets, routineSetForTemplate(tmpl, userStrength[u.ID]))
				}
				exs = append(exs, RoutineExercise{
					ExerciseID:    tmpl.id,
					SupersetGroup: superset,
					RestSeconds:   &rest,
					Sets:          rSets,
				})
			}
			ds.Routines = append(ds.Routines, RoutineRecord{
				ID:        rid,
				OwnerID:   u.ID,
				Rev:       nextRev(u.ID),
				Deleted:   false,
				UpdatedAt: ts,
				Name:      title,
				FolderID:  &fid,
				Position:  ri,
				Notes:     &note,
				Exercises: exs,
				Weekdays:  []int32{int32(ri%7) + 1},
			})
			routineIDs = append(routineIDs, rid)
		}

		// 6. Body weights (~2 weigh-ins per week over 3 years).
		bwCount := totalWeeks * 2
		bwSpan := cfg.ReferenceTime.Sub(historyStart)
		for bi := range bwCount {
			frac := float64(bi) / float64(max(bwCount-1, 1))
			measuredAt := historyStart.Add(time.Duration(frac * float64(bwSpan))).Truncate(time.Minute)
			// Seasonal slow oscillation +/- 2.5 kg plus daily jitter.
			drift := int(2500.0 * math.Sin(frac*math.Pi*4.0))
			jitter := rng.IntN(700) - 350
			wG := max(40000, userBaseBW[u.ID]+drift+jitter)
			deleted := bi > 10 && bi%100 == 0
			ds.BodyWeights = append(ds.BodyWeights, BodyWeightRecord{
				ID:         deterministicUUIDv7(rng, measuredAt),
				OwnerID:    u.ID,
				Rev:        nextRev(u.ID),
				Deleted:    deleted,
				UpdatedAt:  measuredAt.Add(5 * time.Minute),
				MeasuredAt: measuredAt,
				WeightG:    wG,
			})
		}

		// 7. Workouts, exercise entries, and sets with realistic progressive overload and PRs.
		type prTracker struct {
			maxWeight   int
			maxReps     int
			maxVolume   int64
			maxOneRM    float64
			maxDuration int
			maxDistance int
		}
		bestByExercise := make(map[uuid.UUID]*prTracker, len(lib)+len(userCustom))

		spanSeconds := cfg.ReferenceTime.Add(-4 * time.Hour).Sub(historyStart).Seconds()
		for wi := range workoutsPerUser + 1 {
			inProgress := wi == workoutsPerUser
			splitIdx := (wi + uIdx) % len(splitTitles)

			// Choose 5 exercises (4-5 from split + occasional custom or conditioning swap).
			baseSplit := splitIndices[splitIdx]
			exList := make([]exerciseTemplate, 0, len(baseSplit)+1)
			for _, li := range baseSplit {
				exList = append(exList, lib[li])
			}
			if wi%3 == 0 {
				exList[len(exList)-1] = userCustom[wi%len(userCustom)]
			}
			if wi%5 == 0 {
				exList = append(exList, lib[23]) // occasional 6th exercise (rowing)
			}

			// First 15% of workouts look like a Hevy import; the rest come from the app.
			source := "app"
			if !inProgress && wi < workoutsPerUser*15/100 {
				source = "hevy"
			}
			// ~2% of finished workouts are deleted tombstones.
			deleted := !inProgress && wi > 5 && wi%50 == 0

			// Ensure workout duration covers all generated set timestamps.
			minDurMins := max(42, (len(exList)-1)*9+4*2+2)
			var startedAt time.Time
			var finishedAt *time.Time
			var updatedAt time.Time
			if inProgress {
				startedAt = cfg.ReferenceTime.Add(-time.Duration(35+uIdx*7) * time.Minute)
				updatedAt = cfg.ReferenceTime.Add(-time.Duration(2+uIdx) * time.Minute)
			} else {
				progress := float64(wi) / float64(max(workoutsPerUser, 1))
				jitterSec := float64(rng.IntN(14400) - 7200)
				offsetSec := math.Max(0, progress*spanSeconds+jitterSec)
				startedAt = historyStart.Add(time.Duration(offsetSec) * time.Second).Truncate(time.Second)
				dur := time.Duration(minDurMins+rng.IntN(25)) * time.Minute
				fin := startedAt.Add(dur)
				finishedAt = &fin
				updatedAt = fin.Add(30 * time.Second)
			}

			var wID uuid.UUID
			if source == "hevy" {
				// Match docs/sync/import.md deterministic UUIDv5 rule:
				// <userId>:<start_time>:<title>:<occurrence>.
				wID = uuid.NewSHA1(NSHevy, []byte(fmt.Sprintf("%s:%s:%s:0", u.ID, formatWireTime(startedAt), splitTitles[splitIdx])))
			} else {
				wID = deterministicUUIDv7(rng, startedAt)
			}
			wRev := nextRev(u.ID)
			rid := routineIDs[splitIdx]
			var wNotes *string
			if wi%4 == 0 {
				n := "Solid energy, controlled eccentrics."
				wNotes = &n
			}

			ds.Workouts = append(ds.Workouts, WorkoutRecord{
				ID:         wID,
				OwnerID:    u.ID,
				Rev:        wRev,
				Deleted:    deleted,
				UpdatedAt:  updatedAt,
				Title:      splitTitles[splitIdx],
				Notes:      wNotes,
				StartedAt:  startedAt,
				FinishedAt: finishedAt,
				RoutineID:  &rid,
				Source:     source,
			})

			// Progressive overload factor over 3 years: ~1.00 -> ~1.30 with small variance.
			progressFrac := float64(wi) / float64(max(workoutsPerUser, 1))
			overload := 1.0 + 0.30*progressFrac

			for ePos, ex := range exList {
				var eID uuid.UUID
				if source == "hevy" {
					// docs/sync/import.md: <workoutId>:<n>.
					eID = uuid.NewSHA1(NSHevy, []byte(fmt.Sprintf("%s:%d", wID, ePos)))
				} else {
					eID = deterministicUUIDv7(rng, startedAt.Add(time.Duration(ePos+1)*time.Minute))
				}
				rest := 90
				if ex.warmup {
					rest = 150
				}
				var superset *int
				if ePos >= 3 && ePos <= 4 {
					g := 1
					superset = &g
				}
				var eNotes *string
				if ePos == 0 && wi%10 == 0 {
					n := "Pause 1s on chest"
					eNotes = &n
				}

				ds.ExerciseEntries = append(ds.ExerciseEntries, ExerciseEntryRecord{
					ID:            eID,
					OwnerID:       u.ID,
					WorkoutID:     wID,
					Deleted:       deleted,
					UpdatedAt:     updatedAt,
					ExerciseID:    ex.id,
					Position:      ePos,
					SupersetGroup: superset,
					RestSeconds:   &rest,
					Notes:         eNotes,
				})

				setCount := 3
				if ex.warmup {
					setCount = 4
				} else if ex.kind == "distanceDuration" || ex.kind == "duration" {
					setCount = 2
				}

				tracker := bestByExercise[ex.id]
				if tracker == nil {
					tracker = &prTracker{}
					bestByExercise[ex.id] = tracker
				}

				for sPos := range setCount {
					setTime := startedAt.Add(time.Duration(ePos*9+sPos*2+1) * time.Minute)
					var sID uuid.UUID
					if source == "hevy" {
						// docs/sync/import.md: <entryId>:<set_index>.
						sID = uuid.NewSHA1(NSHevy, []byte(fmt.Sprintf("%s:%d", eID, sPos)))
					} else {
						sID = deterministicUUIDv7(rng, setTime)
					}

					setType := "normal"
					if ex.warmup && sPos == 0 {
						setType = "warmup"
					} else if sPos == setCount-1 && wi%7 == 0 {
						setType = "failure"
					} else if sPos == setCount-1 && wi%11 == 0 {
						setType = "drop"
					}

					var completedAt *time.Time
					if !inProgress || ePos < 2 || (ePos == 2 && sPos < 2) {
						t := setTime
						if source == "hevy" {
							// Imported Hevy sets use workout start time.
							t = startedAt
						} else if inProgress && t.After(updatedAt) {
							t = updatedAt
						}
						completedAt = &t
					}

					rec := buildSetRecord(rng, sID, u.ID, wID, eID, deleted, updatedAt, sPos, setType, ex, userStrength[u.ID]*overload, completedAt)

					// Compute PR kinds on completed, non-warmup, non-deleted sets.
					if !deleted && completedAt != nil && setType != "warmup" {
						var prs []string
						if rec.WeightG != nil && *rec.WeightG > 0 && *rec.WeightG > tracker.maxWeight {
							tracker.maxWeight = *rec.WeightG
							prs = append(prs, "weight")
						}
						if rec.Reps != nil && *rec.Reps > tracker.maxReps {
							tracker.maxReps = *rec.Reps
							prs = append(prs, "reps")
						}
						if rec.WeightG != nil && *rec.WeightG > 0 && rec.Reps != nil && *rec.Reps > 0 {
							vol := int64(*rec.WeightG) * int64(*rec.Reps)
							if vol > tracker.maxVolume {
								tracker.maxVolume = vol
								prs = append(prs, "volume")
							}
							// Epley 1RM estimate in grams.
							oneRM := float64(*rec.WeightG) * (1.0 + float64(*rec.Reps)/30.0)
							if oneRM > tracker.maxOneRM {
								tracker.maxOneRM = oneRM
								prs = append(prs, "oneRm")
							}
						}
						if rec.DurationS != nil && *rec.DurationS > tracker.maxDuration {
							tracker.maxDuration = *rec.DurationS
							prs = append(prs, "duration")
						}
						if rec.DistanceM != nil && *rec.DistanceM > tracker.maxDistance {
							tracker.maxDistance = *rec.DistanceM
							prs = append(prs, "distance")
						}
						if len(prs) > 0 {
							rec.PRKinds = prs
							prCandidates[u.ID] = append(prCandidates[u.ID], prCandidate{
								ownerID:   u.ID,
								workoutID: wID,
								setID:     sID,
								at:        *completedAt,
							})
						}
					}
					if rec.PRKinds == nil {
						rec.PRKinds = []string{}
					}

					ds.Sets = append(ds.Sets, rec)
				}
			}
		}
	}

	// 8. Friend reactions to PR sets (never on own sets, deterministic UUIDv5 IDs).
	for _, reactor := range ds.Users {
		for _, target := range ds.Users {
			if reactor.ID == target.ID {
				continue
			}
			cands := prCandidates[target.ID]
			// React to roughly every 4th PR candidate so each user has ~100-200 reactions.
			for ci, c := range cands {
				if (ci+int(reactor.ID[15]))%4 != 0 {
					continue
				}
				ts := c.at.Add(time.Duration(5+rng.IntN(180)) * time.Minute)
				if ts.After(cfg.ReferenceTime) {
					ts = cfg.ReferenceTime
				}
				removed := ci%10 == 0
				ds.Reactions = append(ds.Reactions, ReactionRecord{
					ID:            ReactionID(reactor.ID, c.setID),
					OwnerID:       reactor.ID,
					TargetOwnerID: target.ID,
					WorkoutID:     c.workoutID,
					SetID:         c.setID,
					Removed:       removed,
					Rev:           nextRev(reactor.ID),
					UpdatedAt:     ts,
				})
			}
		}
	}

	// 9. Bump each user's live in-progress workout to the tip rev so rolling a
	// friend's cursor back by 1 rev always exercises a changed-workout pull.
	for i := range ds.Workouts {
		if ds.Workouts[i].FinishedAt == nil {
			ds.Workouts[i].Rev = nextRev(ds.Workouts[i].OwnerID)
		}
	}

	// 10. Final sync_state tips matching the highest rev assigned per user.
	ds.SyncStates = make([]SyncStateRecord, 0, len(ds.Users))
	for _, u := range ds.Users {
		ds.SyncStates = append(ds.SyncStates, SyncStateRecord{
			UserID: u.ID,
			Rev:    userRevs[u.ID],
		})
	}

	return ds
}

func routineSetForTemplate(ex exerciseTemplate, strength float64) RoutineSet {
	s := RoutineSet{Type: "normal"}
	switch ex.kind {
	case "weightReps", "weightedBodyweight":
		w := roundTo2500g(int(float64(ex.baseWeightG) * strength))
		r := ex.baseReps
		s.WeightG = &w
		s.Reps = &r
	case "assistedBodyweight":
		w := ex.baseWeightG
		r := ex.baseReps
		s.WeightG = &w
		s.Reps = &r
	case "repsOnly":
		r := ex.baseReps
		s.Reps = &r
	case "duration":
		d := ex.baseDuration
		s.DurationS = &d
	case "weightDuration":
		w := roundTo2500g(int(float64(ex.baseWeightG) * strength))
		d := ex.baseDuration
		s.WeightG = &w
		s.DurationS = &d
	case "distanceDuration":
		d := ex.baseDuration
		dist := ex.baseDistance
		s.DurationS = &d
		s.DistanceM = &dist
	}
	return s
}

func buildSetRecord(
	rng *rand.Rand,
	id, ownerID, workoutID, entryID uuid.UUID,
	deleted bool,
	updatedAt time.Time,
	position int,
	setType string,
	ex exerciseTemplate,
	scale float64,
	completedAt *time.Time,
) SetRecord {
	rec := SetRecord{
		ID:          id,
		OwnerID:     ownerID,
		WorkoutID:   workoutID,
		EntryID:     entryID,
		Deleted:     deleted,
		UpdatedAt:   updatedAt,
		Position:    position,
		Type:        setType,
		CompletedAt: completedAt,
		PRKinds:     []string{},
	}

	weightMul := scale
	switch setType {
	case "warmup":
		weightMul *= 0.6
	case "drop":
		weightMul *= 0.8
	}

	switch ex.kind {
	case "weightReps", "weightedBodyweight":
		w := roundTo2500g(int(float64(ex.baseWeightG) * weightMul * (0.95 + rng.Float64()*0.10)))
		w = min(max(w, 2500), 500000)
		reps := max(1, ex.baseReps+rng.IntN(5)-2)
		rec.WeightG = &w
		rec.Reps = &reps
	case "assistedBodyweight":
		// Less assistance (closer to 0) as strength increases; stays negative per spec.
		assist := -max(2500, roundTo2500g(int(float64(-ex.baseWeightG)/math.Max(scale, 0.5))))
		reps := max(1, ex.baseReps+rng.IntN(5)-2)
		rec.WeightG = &assist
		rec.Reps = &reps
	case "repsOnly":
		reps := max(1, int(math.Round(float64(ex.baseReps)*scale))+rng.IntN(5)-2)
		rec.Reps = &reps
	case "duration":
		dur := max(10, int(math.Round(float64(ex.baseDuration)*scale))+rng.IntN(15)-5)
		rec.DurationS = &dur
	case "weightDuration":
		w := roundTo2500g(int(float64(ex.baseWeightG) * weightMul))
		w = max(w, 2500)
		dur := max(10, ex.baseDuration+rng.IntN(15)-5)
		rec.WeightG = &w
		rec.DurationS = &dur
	case "distanceDuration":
		dur := max(60, ex.baseDuration+rng.IntN(120)-60)
		dist := max(100, int(math.Round(float64(ex.baseDistance)*scale))+rng.IntN(300)-150)
		rec.DurationS = &dur
		rec.DistanceM = &dist
	}

	if setType != "warmup" && completedAt != nil && rng.IntN(3) != 0 {
		// RPE 6.5 to 10.0 in steps of 0.5.
		rpe := 6.5 + float64(rng.IntN(8))*0.5
		rec.RPE = &rpe
	}

	return rec
}

func roundTo2500g(g int) int {
	if g == 0 {
		return 0
	}
	return int(math.Round(float64(g)/2500.0)) * 2500
}

// deterministicUUIDv7 generates an RFC 9562 UUIDv7 using timestamp ts and
// deterministic random bits from rng.
func deterministicUUIDv7(rng *rand.Rand, ts time.Time) uuid.UUID {
	var u uuid.UUID
	ms := uint64(max(0, ts.UTC().UnixMilli()))
	var tsBuf [8]byte
	binary.BigEndian.PutUint64(tsBuf[:], ms)
	copy(u[0:6], tsBuf[2:8])

	var tail [10]byte
	binary.BigEndian.PutUint64(tail[0:8], rng.Uint64())
	binary.BigEndian.PutUint16(tail[8:10], uint16(rng.Uint32())) //nolint:gosec // G115: deliberate truncation to 16 random bits
	copy(u[6:], tail[:])

	u[6] = (u[6] & 0x0f) | 0x70 // version 7
	u[8] = (u[8] & 0x3f) | 0x80 // RFC 4122 variant
	return u
}

// EntityPushOpsForUser returns all non-reaction POST /v1/sync/push operations
// owned by userID, ordered so parents always precede children. Replay every
// user's entity ops before replaying ReactionPushOpsForUser so cross-user
// reactions always find their target workout and set.
func (d *Dataset) EntityPushOpsForUser(userID uuid.UUID) []PushOp {
	return d.pushOpsForUser(userID, true, false)
}

// ReactionPushOpsForUser returns only the reaction POST /v1/sync/push
// operations owned by userID.
func (d *Dataset) ReactionPushOpsForUser(userID uuid.UUID) []PushOp {
	return d.pushOpsForUser(userID, false, true)
}

// PushOpsForUser converts all records owned by userID (entities followed by
// reactions) into spec-valid POST /v1/sync/push operations ordered so parents
// always precede children. For multi-user replay through POST /v1/sync/push,
// prefer ReplayPushBatches so all users' workouts exist before any reactions.
func (d *Dataset) PushOpsForUser(userID uuid.UUID) []PushOp {
	return d.pushOpsForUser(userID, true, true)
}

func (d *Dataset) pushOpsForUser(userID uuid.UUID, includeEntities, includeReactions bool) []PushOp {
	var user *DatasetUser
	userIdx := 0
	for i := range d.Users {
		if d.Users[i].ID == userID {
			user = &d.Users[i]
			userIdx = i
			break
		}
	}
	if user == nil {
		return nil
	}

	rng := rand.New(rand.NewPCG(d.opSeed, uint64(userIdx+1)*0x9e3779b97f4a7c15)) //nolint:gosec // G404: deterministic opId generation
	opTime := d.Config.ReferenceTime
	nextOpID := func() uuid.UUID {
		opTime = opTime.Add(time.Millisecond)
		return deterministicUUIDv7(rng, opTime)
	}

	var ops []PushOp

	if includeEntities {
		// Profile patch (accounts creates the row; clients only patch it).
		ops = append(ops, PushOp{
			OpID:   nextOpID(),
			Entity: "profile",
			ID:     user.ID,
			Kind:   "upsert",
			Fields: map[string]any{
				"displayName": user.DisplayName,
				"weightUnit":  user.WeightUnit,
			},
		})

		for _, ce := range d.CustomExercises {
			if ce.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "customExercise",
				ID:     ce.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"name":             ce.Name,
					"kind":             ce.Kind,
					"equipment":        ce.Equipment,
					"primaryMuscles":   ce.PrimaryMuscles,
					"secondaryMuscles": ce.SecondaryMuscles,
					"archived":         ce.Archived,
					"sides":            ce.Sides,
				},
			})
		}

		for _, f := range d.RoutineFolders {
			if f.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "routineFolder",
				ID:     f.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"name":     f.Name,
					"position": f.Position,
				},
			})
			if f.Deleted {
				ops = append(ops, PushOp{
					OpID:   nextOpID(),
					Entity: "routineFolder",
					ID:     f.ID,
					Kind:   "delete",
				})
			}
		}

		for _, r := range d.Routines {
			if r.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "routine",
				ID:     r.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"name":      r.Name,
					"folderId":  r.FolderID,
					"position":  r.Position,
					"notes":     r.Notes,
					"exercises": r.Exercises,
					"weekdays":  r.Weekdays,
				},
			})
			if r.Deleted {
				ops = append(ops, PushOp{
					OpID:   nextOpID(),
					Entity: "routine",
					ID:     r.ID,
					Kind:   "delete",
				})
			}
		}

		for _, bw := range d.BodyWeights {
			if bw.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "bodyWeight",
				ID:     bw.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"measuredAt": formatWireTime(bw.MeasuredAt),
					"weightG":    bw.WeightG,
				},
			})
			if bw.Deleted {
				ops = append(ops, PushOp{
					OpID:   nextOpID(),
					Entity: "bodyWeight",
					ID:     bw.ID,
					Kind:   "delete",
				})
			}
		}

		// Index entries by workout and sets by entry so every workout streams
		// parent -> entries -> sets -> optional workout delete.
		entriesByWorkout := make(map[uuid.UUID][]ExerciseEntryRecord)
		for _, e := range d.ExerciseEntries {
			if e.OwnerID == userID {
				entriesByWorkout[e.WorkoutID] = append(entriesByWorkout[e.WorkoutID], e)
			}
		}
		setsByEntry := make(map[uuid.UUID][]SetRecord)
		for _, s := range d.Sets {
			if s.OwnerID == userID {
				setsByEntry[s.EntryID] = append(setsByEntry[s.EntryID], s)
			}
		}

		for _, w := range d.Workouts {
			if w.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "workout",
				ID:     w.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"title":      w.Title,
					"notes":      w.Notes,
					"startedAt":  formatWireTime(w.StartedAt),
					"finishedAt": formatWireTimePtr(w.FinishedAt),
					"routineId":  w.RoutineID,
					"source":     w.Source,
				},
			})
			for _, e := range entriesByWorkout[w.ID] {
				ops = append(ops, PushOp{
					OpID:   nextOpID(),
					Entity: "exerciseEntry",
					ID:     e.ID,
					Kind:   "upsert",
					Fields: map[string]any{
						"workoutId":     e.WorkoutID,
						"exerciseId":    e.ExerciseID,
						"position":      e.Position,
						"supersetGroup": e.SupersetGroup,
						"restSeconds":   e.RestSeconds,
						"sides":         e.Sides,
						"notes":         e.Notes,
					},
				})
				for _, s := range setsByEntry[e.ID] {
					ops = append(ops, PushOp{
						OpID:   nextOpID(),
						Entity: "set",
						ID:     s.ID,
						Kind:   "upsert",
						Fields: map[string]any{
							"workoutId":   s.WorkoutID,
							"entryId":     s.EntryID,
							"position":    s.Position,
							"type":        s.Type,
							"weightG":     s.WeightG,
							"reps":        s.Reps,
							"durationS":   s.DurationS,
							"distanceM":   s.DistanceM,
							"rpe":         s.RPE,
							"completedAt": formatWireTimePtr(s.CompletedAt),
							"prKinds":     s.PRKinds,
						},
					})
				}
			}
			if w.Deleted {
				ops = append(ops, PushOp{
					OpID:   nextOpID(),
					Entity: "workout",
					ID:     w.ID,
					Kind:   "delete",
				})
			}
		}
	}

	if includeReactions {
		// Offset opTime when generating reactions separately so opIds remain
		// unique even when callers combine EntityPushOpsForUser + ReactionPushOpsForUser.
		if !includeEntities {
			opTime = opTime.Add(time.Hour)
		}
		for _, rx := range d.Reactions {
			if rx.OwnerID != userID {
				continue
			}
			ops = append(ops, PushOp{
				OpID:   nextOpID(),
				Entity: "reaction",
				ID:     rx.ID,
				Kind:   "upsert",
				Fields: map[string]any{
					"workoutId": rx.WorkoutID,
					"setId":     rx.SetID,
					"removed":   rx.Removed,
				},
			})
		}
	}

	return ops
}

// PushBatchesForUser exports userID's records as validated POST /v1/sync/push
// JSON batches honoring MaxPushBatchOps (200) and MaxPushBatchBytes (256 KiB).
func (d *Dataset) PushBatchesForUser(userID uuid.UUID) ([]EncodedPushBatch, error) {
	ops := d.PushOpsForUser(userID)
	return BuildPushBatches(userID, ops, MaxPushBatchOps, MaxPushBatchBytes)
}

// ReplayPushBatches exports all users' POST /v1/sync/push batches in a valid
// deterministic replay sequence: Phase 1 emits every user's non-reaction
// entities (profile, custom exercises, folders, routines, body weights,
// workouts, entries, sets), and Phase 2 emits every user's cross-user
// reactions after all referenced workouts and sets exist.
func (d *Dataset) ReplayPushBatches() ([]EncodedPushBatch, error) {
	var all []EncodedPushBatch
	for _, u := range d.Users {
		batches, err := BuildPushBatches(u.ID, d.EntityPushOpsForUser(u.ID), MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil {
			return nil, fmt.Errorf("entity batches for %s: %w", u.Username, err)
		}
		all = append(all, batches...)
	}
	for _, u := range d.Users {
		batches, err := BuildPushBatches(u.ID, d.ReactionPushOpsForUser(u.ID), MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil {
			return nil, fmt.Errorf("reaction batches for %s: %w", u.Username, err)
		}
		all = append(all, batches...)
	}
	return all, nil
}

// AllPushBatches exports validated POST /v1/sync/push batches grouped by user.
// For multi-user replay through POST /v1/sync/push, use ReplayPushBatches so
// cross-user reactions run after all users' workouts are created.
func (d *Dataset) AllPushBatches() (map[uuid.UUID][]EncodedPushBatch, error) {
	out := make(map[uuid.UUID][]EncodedPushBatch, len(d.Users))
	for _, u := range d.Users {
		batches, err := d.PushBatchesForUser(u.ID)
		if err != nil {
			return nil, fmt.Errorf("user %s: %w", u.Username, err)
		}
		out[u.ID] = batches
	}
	return out, nil
}

// BuildSetLogBatch constructs a small (1-10 op) POST /v1/sync/push batch that
// logs completed sets into an existing workout and exercise entry, matching
// the sync-push-set budget scenario in docs/sync/server.md.
func (d *Dataset) BuildSetLogBatch(userID, workoutID, entryID uuid.UUID, setCount int, seed uint64) (EncodedPushBatch, error) {
	if setCount < 1 || setCount > 10 {
		return EncodedPushBatch{}, fmt.Errorf("setCount must be 1..10, got %d", setCount)
	}
	rng := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)) //nolint:gosec // G404: deterministic synthetic payload
	now := d.Config.ReferenceTime
	ops := make([]PushOp, 0, setCount)
	for i := range setCount {
		ts := now.Add(time.Duration(i+1) * time.Second)
		w := 80000 + i*2500
		reps := 8
		rpe := 8.0
		ops = append(ops, PushOp{
			OpID:   deterministicUUIDv7(rng, ts),
			Entity: "set",
			ID:     deterministicUUIDv7(rng, ts.Add(time.Millisecond)),
			Kind:   "upsert",
			Fields: map[string]any{
				"workoutId":   workoutID,
				"entryId":     entryID,
				"position":    100 + i,
				"type":        "normal",
				"weightG":     w,
				"reps":        reps,
				"durationS":   nil,
				"distanceM":   nil,
				"rpe":         rpe,
				"completedAt": formatWireTime(ts),
				"prKinds":     []string{},
			},
		})
	}
	batches, err := BuildPushBatches(userID, ops, MaxPushBatchOps, MaxPushBatchBytes)
	if err != nil {
		return EncodedPushBatch{}, err
	}
	return batches[0], nil
}

// BuildPushBatches packs ops into JSON POST /v1/sync/push request payloads
// where every batch has at most maxOps operations and at most maxBytes bytes,
// and every op's fields object fits within MaxOpFieldsBytes (16 KiB).
func BuildPushBatches(userID uuid.UUID, ops []PushOp, maxOps, maxBytes int) ([]EncodedPushBatch, error) {
	if maxOps <= 0 {
		maxOps = MaxPushBatchOps
	}
	if maxOps > MaxPushBatchOps {
		return nil, fmt.Errorf("maxOps %d exceeds protocol limit %d", maxOps, MaxPushBatchOps)
	}
	if maxBytes <= 0 {
		maxBytes = MaxPushBatchBytes
	}
	if maxBytes > MaxPushBatchBytes {
		return nil, fmt.Errorf("maxBytes %d exceeds protocol limit %d", maxBytes, MaxPushBatchBytes)
	}
	if len(ops) == 0 {
		return nil, nil
	}

	const (
		prefix = `{"ops":[`
		suffix = `]}`
	)
	overhead := len(prefix) + len(suffix)

	var batches []EncodedPushBatch
	var curOps []PushOp
	var buf bytes.Buffer
	buf.Grow(min(maxBytes, 64*1024))

	flush := func() {
		if len(curOps) == 0 {
			return
		}
		buf.WriteString(suffix)
		payload := make([]byte, buf.Len())
		copy(payload, buf.Bytes())
		batches = append(batches, EncodedPushBatch{
			UserID:  userID,
			Ops:     curOps,
			Payload: payload,
		})
		curOps = nil
		buf.Reset()
	}

	for i, op := range ops {
		if op.Kind == "upsert" && op.Fields != nil {
			fb, err := json.Marshal(op.Fields)
			if err != nil {
				return nil, fmt.Errorf("marshal op %d fields: %w", i, err)
			}
			if len(fb) > MaxOpFieldsBytes {
				return nil, fmt.Errorf("op %d (%s/%s) fields size %d exceeds %d bytes", i, op.Entity, op.ID, len(fb), MaxOpFieldsBytes)
			}
		}

		raw, err := json.Marshal(op)
		if err != nil {
			return nil, fmt.Errorf("marshal op %d: %w", i, err)
		}
		if overhead+len(raw) > maxBytes {
			return nil, fmt.Errorf("op %d (%s/%s) size %d exceeds max batch bytes %d", i, op.Entity, op.ID, overhead+len(raw), maxBytes)
		}

		if len(curOps) > 0 {
			projected := buf.Len() + 1 + len(raw) + len(suffix)
			if len(curOps) >= maxOps || projected > maxBytes {
				flush()
			}
		}

		if len(curOps) == 0 {
			buf.WriteString(prefix)
		} else {
			buf.WriteByte(',')
		}
		buf.Write(raw)
		curOps = append(curOps, op)
	}
	flush()

	return batches, nil
}

func formatWireTime(t time.Time) string {
	return t.UTC().Format(wireTimeLayout)
}

func formatWireTimePtr(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format(wireTimeLayout)
}
