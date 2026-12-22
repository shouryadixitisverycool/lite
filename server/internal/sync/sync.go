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
	MaxCursorBytes      = 32 << 10 // >2x worst-case cursor size at MaxFriends + self
	WorkoutChunkSize    = 20
	EntityChunkSize     = 200
	StatementTimeoutMS  = 5000
	FriendInviteTTL     = 7 * 24 * time.Hour
	AppliedOpsRetention = 90 * 24 * time.Hour
)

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
type Notifier interface {
	NotifyPush(ownerID, sourceDeviceID uuid.UUID)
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
