package sync

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Timestamp marshals as UTC RFC 3339 with millisecond precision per the spec:
// "2026-12-15T09:30:00.123Z".
type Timestamp time.Time

const tsFormat = "2006-01-02T15:04:05.000Z"

// MarshalJSON formats t in UTC with millisecond precision. The layout has no
// characters that need JSON escaping, so it appends the quoted string
// directly instead of going through json.Marshal.
func (t Timestamp) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, len(tsFormat)+2)
	b = append(b, '"')
	b = time.Time(t).UTC().AppendFormat(b, tsFormat)
	return append(b, '"'), nil
}

func tsPtr(t *time.Time) *Timestamp {
	if t == nil {
		return nil
	}
	v := Timestamp(*t)
	return &v
}

// RawOp is one operation decoded from POST /v1/sync/push. Fields beyond opId
// stay raw so malformed fields reject only this operation rather than the whole batch.
type RawOp struct {
	OpID   uuid.UUID
	Entity json.RawMessage
	ID     json.RawMessage
	Kind   json.RawMessage
	Fields json.RawMessage
	HasFld bool
}

// OpResult is one per-op result in POST /v1/sync/push.
type OpResult struct {
	OpID          uuid.UUID
	Status        string // "applied" | "duplicate" | "rejected"
	Code          string
	DeletedEntity string
	DeletedID     *uuid.UUID
	Message       string
	Current       any
}

// MarshalJSON formats applied/duplicate minimally and always includes "current"
// (even when null) on rejected operations.
func (r OpResult) MarshalJSON() ([]byte, error) {
	if r.Status != "rejected" {
		type okResult struct {
			OpID   uuid.UUID `json:"opId"`
			Status string    `json:"status"`
		}
		return json.Marshal(okResult{OpID: r.OpID, Status: r.Status})
	}
	if r.Code == "deleted" && r.DeletedEntity != "" && r.DeletedID != nil {
		type deletedResult struct {
			OpID          uuid.UUID  `json:"opId"`
			Status        string     `json:"status"`
			Code          string     `json:"code"`
			DeletedEntity string     `json:"deletedEntity"`
			DeletedID     *uuid.UUID `json:"deletedId"`
			Message       string     `json:"message"`
			Current       any        `json:"current"`
		}
		return json.Marshal(deletedResult(r))
	}
	type rejectedResult struct {
		OpID    uuid.UUID `json:"opId"`
		Status  string    `json:"status"`
		Code    string    `json:"code"`
		Message string    `json:"message"`
		Current any       `json:"current"`
	}
	return json.Marshal(rejectedResult{
		OpID:    r.OpID,
		Status:  r.Status,
		Code:    r.Code,
		Message: r.Message,
		Current: r.Current,
	})
}

// PushResponse is the response body for POST /v1/sync/push.
type PushResponse struct {
	Rev     int64      `json:"rev"`
	Results []OpResult `json:"results"`
}

// Owner is an entry in the pull response's owners list.
type Owner struct {
	UserID       uuid.UUID  `json:"userId"`
	Self         bool       `json:"self"`
	DisplayName  string     `json:"displayName"`
	FriendsSince *Timestamp `json:"friendsSince"`
	// Invited says that this friend accepted the caller's invite. Left out for
	// clients before ProtocolInbox, and for the caller.
	Invited *bool `json:"invited,omitempty"`
}

// Profile is the caller's own profile on the wire. A friend's is never sent:
// they get only the name, in Owner.
type Profile struct {
	ID               uuid.UUID `json:"id"`
	DisplayName      string    `json:"displayName"`
	WeightUnit       string    `json:"weightUnit"`
	PrivateByDefault bool      `json:"privateByDefault"`
	UpdatedAt        Timestamp `json:"updatedAt"`
}

// Workout is a workout with nested live entries and sets on the wire.
type Workout struct {
	ID         uuid.UUID       `json:"id"`
	OwnerID    uuid.UUID       `json:"ownerId"`
	UpdatedAt  Timestamp       `json:"updatedAt"`
	Title      string          `json:"title"`
	Notes      *string         `json:"notes"`
	StartedAt  Timestamp       `json:"startedAt"`
	FinishedAt *Timestamp      `json:"finishedAt"`
	RoutineID  *uuid.UUID      `json:"routineId"`
	Source     string          `json:"source"`
	Entries    []ExerciseEntry `json:"entries"`

	// Left out for clients before ProtocolSocial. Private is only ever true
	// for the owner.
	Private   *bool             `json:"private,omitempty"`
	Reactions []WorkoutReaction `json:"reactions,omitzero"`
	Comments  []Comment         `json:"comments,omitzero"`
}

// WorkoutReaction is an active reaction nested in its workout. SetID is nil
// when it's on the whole workout.
type WorkoutReaction struct {
	ID        uuid.UUID  `json:"id"`
	OwnerID   uuid.UUID  `json:"ownerId"`
	SetID     *uuid.UUID `json:"setId"`
	Emoji     string     `json:"emoji"`
	UpdatedAt Timestamp  `json:"updatedAt"`
}

// Comment is a live comment nested in its workout.
type Comment struct {
	ID        uuid.UUID `json:"id"`
	OwnerID   uuid.UUID `json:"ownerId"`
	Text      string    `json:"text"`
	CreatedAt Timestamp `json:"createdAt"`
}

// Person names the author of a reaction or comment. They may not be the
// caller's friend, so it never carries anything else.
type Person struct {
	UserID      uuid.UUID `json:"userId"`
	DisplayName string    `json:"displayName"`
}

// ExerciseEntry is a nested exercise entry inside Workout on the wire.
type ExerciseEntry struct {
	ID            uuid.UUID `json:"id"`
	ExerciseID    uuid.UUID `json:"exerciseId"`
	Position      int32     `json:"position"`
	SupersetGroup *int32    `json:"supersetGroup"`
	RestSeconds   *int32    `json:"restSeconds"`
	Sides         *int32    `json:"sides"`
	Notes         *string   `json:"notes"`
	Sets          []Set     `json:"sets"`
}

// Set is a nested set inside ExerciseEntry on the wire.
type Set struct {
	ID          uuid.UUID  `json:"id"`
	Position    int32      `json:"position"`
	Type        string     `json:"type"`
	WeightG     *int32     `json:"weightG"`
	Reps        *int32     `json:"reps"`
	DurationS   *int32     `json:"durationS"`
	DistanceM   *int32     `json:"distanceM"`
	RPE         *float64   `json:"rpe"`
	CompletedAt *Timestamp `json:"completedAt"`
	PRKinds     []string   `json:"prKinds"`
	// Side names the side that WeightG, Reps and CompletedAt belong to: left,
	// right, leftOnly or rightOnly. Nil for an even set. The Other fields hold
	// the other side. A friend never gets them before it is logged.
	Side             *string    `json:"side"`
	OtherWeightG     *int32     `json:"otherWeightG"`
	OtherReps        *int32     `json:"otherReps"`
	OtherCompletedAt *Timestamp `json:"otherCompletedAt"`
}

// CustomExercise is a user-defined exercise on the wire.
type CustomExercise struct {
	ID               uuid.UUID `json:"id"`
	OwnerID          uuid.UUID `json:"ownerId"`
	UpdatedAt        Timestamp `json:"updatedAt"`
	Name             string    `json:"name"`
	Kind             string    `json:"kind"`
	Equipment        *string   `json:"equipment"`
	PrimaryMuscles   []string  `json:"primaryMuscles"`
	SecondaryMuscles []string  `json:"secondaryMuscles"`
	Archived         bool      `json:"archived"`
	Sides            int32     `json:"sides"`
}

// RoutineSet is one planned set inside a RoutineExercise.
type RoutineSet struct {
	Type      string `json:"type"`
	WeightG   *int32 `json:"weightG"`
	Reps      *int32 `json:"reps"`
	DurationS *int32 `json:"durationS"`
	DistanceM *int32 `json:"distanceM"`
}

// RoutineExercise is one exercise entry inside a Routine.
type RoutineExercise struct {
	ExerciseID    uuid.UUID    `json:"exerciseId"`
	SupersetGroup *int32       `json:"supersetGroup"`
	RestSeconds   *int32       `json:"restSeconds"`
	Notes         *string      `json:"notes"`
	Sets          []RoutineSet `json:"sets"`
}

// RoutineRightSide is the right side of one planned set of a Routine. The set
// is found by its exercise and its number among all sets of that exercise in
// the routine, and only counts while it still has WeightG and Reps. The server
// stores the item and never matches it.
type RoutineRightSide struct {
	ExerciseID   uuid.UUID `json:"exerciseId"`
	SetNumber    int32     `json:"setNumber"`
	WeightG      *int32    `json:"weightG"`
	Reps         *int32    `json:"reps"`
	RightWeightG *int32    `json:"rightWeightG"`
	RightReps    *int32    `json:"rightReps"`
}

// Routine is a workout routine template on the wire.
type Routine struct {
	ID        uuid.UUID         `json:"id"`
	OwnerID   uuid.UUID         `json:"ownerId"`
	UpdatedAt Timestamp         `json:"updatedAt"`
	Name      string            `json:"name"`
	FolderID  *uuid.UUID        `json:"folderId"`
	Position  int32             `json:"position"`
	Notes     *string           `json:"notes"`
	Exercises []RoutineExercise `json:"exercises"`
	// Weekdays is ascending, 1 (Monday) to 7 (Sunday). Never nil: empty means unscheduled.
	Weekdays []int32 `json:"weekdays"`
	// RightSides is never nil: empty means every planned set is even.
	RightSides []RoutineRightSide `json:"rightSides"`
}

// RoutineFolder is a folder grouping routines on the wire.
type RoutineFolder struct {
	ID        uuid.UUID `json:"id"`
	OwnerID   uuid.UUID `json:"ownerId"`
	UpdatedAt Timestamp `json:"updatedAt"`
	Name      string    `json:"name"`
	Position  int32     `json:"position"`
}

// BodyWeight is a private body-weight measurement on the wire.
type BodyWeight struct {
	ID         uuid.UUID `json:"id"`
	OwnerID    uuid.UUID `json:"ownerId"`
	UpdatedAt  Timestamp `json:"updatedAt"`
	MeasuredAt Timestamp `json:"measuredAt"`
	WeightG    int32     `json:"weightG"`
}

// ExerciseNote is a user's lasting note on an exercise on the wire. Private to
// its owner. A cleared note has a null text.
type ExerciseNote struct {
	ID         uuid.UUID `json:"id"`
	OwnerID    uuid.UUID `json:"ownerId"`
	UpdatedAt  Timestamp `json:"updatedAt"`
	ExerciseID uuid.UUID `json:"exerciseId"`
	Text       *string   `json:"text"`
}

// ExerciseSetting is how a user does an exercise on the wire. Private to its
// owner.
type ExerciseSetting struct {
	ID         uuid.UUID `json:"id"`
	OwnerID    uuid.UUID `json:"ownerId"`
	UpdatedAt  Timestamp `json:"updatedAt"`
	ExerciseID uuid.UUID `json:"exerciseId"`
	DoneAs     string    `json:"doneAs"`
}

// InboxMark is how far a user has read their notifications on the wire. Private
// to its owner.
type InboxMark struct {
	ID        uuid.UUID  `json:"id"`
	OwnerID   uuid.UUID  `json:"ownerId"`
	UpdatedAt Timestamp  `json:"updatedAt"`
	Key       string     `json:"key"`
	SeenAt    *Timestamp `json:"seenAt"`
	ClearedAt *Timestamp `json:"clearedAt"`
}

// Reaction is a set reaction in the top-level list that clients before
// ProtocolSocial read.
type Reaction struct {
	ID            uuid.UUID `json:"id"`
	OwnerID       uuid.UUID `json:"ownerId"`
	TargetOwnerID uuid.UUID `json:"targetOwnerId"`
	UpdatedAt     Timestamp `json:"updatedAt"`
	WorkoutID     uuid.UUID `json:"workoutId"`
	SetID         uuid.UUID `json:"setId"`
	Removed       bool      `json:"removed"`
}

// Tombstone marks a deleted top-level row in a pull response.
type Tombstone struct {
	Entity  string    `json:"entity"`
	ID      uuid.UUID `json:"id"`
	OwnerID uuid.UUID `json:"ownerId"`
}

// PullResponse is the response body for GET /v1/sync/pull.
type PullResponse struct {
	ServerTime      Timestamp        `json:"serverTime"`
	Owners          []Owner          `json:"owners"`
	Profile         *Profile         `json:"profile"`
	Workouts        []Workout        `json:"workouts"`
	CustomExercises []CustomExercise `json:"customExercises"`
	Routines        []Routine        `json:"routines"`
	RoutineFolders  []RoutineFolder  `json:"routineFolders"`
	BodyWeights     []BodyWeight     `json:"bodyWeights"`
	// Left out for clients before ProtocolNotes.
	ExerciseNotes []ExerciseNote `json:"exerciseNotes,omitzero"`
	// Left out for clients before ProtocolExerciseSettings.
	ExerciseSettings []ExerciseSetting `json:"exerciseSettings,omitzero"`
	// Left out for clients before ProtocolInbox.
	InboxMarks []InboxMark `json:"inboxMarks,omitzero"`
	Reactions  []Reaction  `json:"reactions"`
	Deleted    []Tombstone `json:"deleted"`
	People     []Person    `json:"people,omitzero"`
	Cursor     string      `json:"cursor"`
	HasMore    bool        `json:"hasMore"`
	Reset      bool        `json:"reset"`
}

// FriendInvite is returned by POST /v1/invites.
type FriendInvite struct {
	Token     string    `json:"token"`
	URL       string    `json:"url"`
	ExpiresAt Timestamp `json:"expiresAt"`
}

// InvitePreview is the response body for GET /v1/invites/{token}.
type InvitePreview struct {
	Inviter FriendInfo `json:"inviter"`
}

// FriendInfo is the friend summary returned by POST /v1/invites/{token}/accept.
type FriendInfo struct {
	UserID      uuid.UUID `json:"userId"`
	DisplayName string    `json:"displayName"`
}

// AcceptInviteResponse is the response body for POST /v1/invites/{token}/accept.
type AcceptInviteResponse struct {
	Friend FriendInfo `json:"friend"`
}
