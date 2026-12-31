// Package sync implements the lite sync protocol (push, pull, friendships,
// invites, and applied_ops maintenance).
package sync

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Protocol limits and defaults from docs/sync-protocol.md and docs/sync/server.md.
const (
	MaxOpsPerPush       = 200
	MaxPushBodyBytes    = 1 << 20  // 1 MiB
	MaxFieldsBytes      = 16 << 10 // 16 KiB
	DefaultPullLimit    = 1000
	MaxPullLimit        = 2000
	MaxFriends          = 200
	MaxCursorBytes      = 32 << 10 // a cursor at MaxFriends is about 26 KiB
	WorkoutChunkSize    = 20
	EntityChunkSize     = 200
	FriendInviteTTL     = 7 * 24 * time.Hour
	AppliedOpsRetention = 90 * 24 * time.Hour

	// ProtocolSocial is the first protocol version with nested reactions,
	// comments and private workouts.
	ProtocolSocial = 3
	// ProtocolNotes is the first protocol version with lasting exercise notes.
	ProtocolNotes = 5
	// ProtocolExerciseSettings is the first protocol version with how an
	// exercise is done.
	ProtocolExerciseSettings = 7
	// ProtocolInbox is the first protocol version with read marks for
	// notifications, and with who invited whom.
	ProtocolInbox  = 8
	maxInboxKeyLen = 100
	// MaxCommentsPerWorkout caps one person's comments on one workout,
	// deleted ones included.
	MaxCommentsPerWorkout = 50
	MaxCommentRunes       = 500
	// DefaultReactionEmoji is what a reaction without an emoji means.
	DefaultReactionEmoji = "👏"
)

// nsReaction is NS_REACTION in packages/core/src/protocol/ids.ts.
var nsReaction = uuid.MustParse("4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c01")

// SetReactionID is the only ID a reaction by reactor on a set may have.
func SetReactionID(reactor, setID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(nsReaction, []byte(reactor.String()+":"+setID.String()))
}

// WorkoutReactionID is the only ID a reaction by reactor on a whole workout
// may have.
func WorkoutReactionID(reactor, workoutID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(nsReaction, []byte(reactor.String()+":workout:"+workoutID.String()))
}

// nsExerciseNote is NS_EXERCISE_NOTE in packages/core/src/protocol/ids.ts.
var nsExerciseNote = uuid.MustParse("4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c04")

// ExerciseNoteID is the only ID owner's note on an exercise may have.
func ExerciseNoteID(owner, exerciseID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(nsExerciseNote, []byte(owner.String()+":"+exerciseID.String()))
}

// nsExerciseSetting is NS_EXERCISE_SETTING in packages/core/src/protocol/ids.ts.
var nsExerciseSetting = uuid.MustParse("4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c05")

// ExerciseSettingID is the only ID owner's setting of an exercise may have.
func ExerciseSettingID(owner, exerciseID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(nsExerciseSetting, []byte(owner.String()+":"+exerciseID.String()))
}

// nsInboxMark is NS_INBOX_MARK in packages/core/src/protocol/ids.ts.
var nsInboxMark = uuid.MustParse("d5b0c6e2-3f47-4a1e-8c29-7b6e0f94a318")

// InboxMarkID is the only ID owner's mark on key may have.
func InboxMarkID(owner uuid.UUID, key string) uuid.UUID {
	return uuid.NewSHA1(nsInboxMark, []byte(owner.String()+":"+key))
}

// Domain errors mapped by HTTP handlers.
var (
	ErrInviteNotFound     = errors.New("invite not found")
	ErrInviteExpired      = errors.New("invite expired or already used")
	ErrAlreadyFriends     = errors.New("already friends")
	ErrSelfInvite         = errors.New("cannot accept your own invite")
	ErrNotFriends         = errors.New("not friends")
	ErrFriendLimitReached = errors.New("friend limit reached")
)

// Notifier receives post-commit notifications for the live WebSocket hub.
// SetFriend takes u1Rev (the committed sync_state.rev of the lexicographically
// smaller user ID in the pair) so out-of-order post-commit callbacks cannot
// make the hub's friend cache drift from PostgreSQL.
//
// NotifyPush says that ownerID's data changed. Friends hear about it only when
// toFriends is set, because even an empty nudge says that ownerID did something.
type Notifier interface {
	NotifyPush(ownerID, sourceDeviceID uuid.UUID, toFriends bool)
	SetFriend(a, b uuid.UUID, isFriend bool, u1Rev int64)
	NotifyFriendship(a, b uuid.UUID)
	NotifyUnfriend(a, b uuid.UUID)
}

// Service executes sync and social operations against PostgreSQL.
type Service struct {
	pool     *pgxpool.Pool
	notifier Notifier
	activity ActivitySink
	now      func() time.Time
}

// Options configures optional hooks on Service.
type Options struct {
	Notifier Notifier
	// Activity hears what each push did, for push notifications. Nil when
	// they're off.
	Activity ActivitySink
	Now      func() time.Time
}

// New creates a sync Service backed by pool.
func New(pool *pgxpool.Pool, opts Options) *Service {
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Service{
		pool:     pool,
		notifier: opts.Notifier,
		activity: opts.Activity,
		now:      nowFn,
	}
}

func setLocalStatementTimeout(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, "SET LOCAL statement_timeout = '5000ms'")
	return err
}
