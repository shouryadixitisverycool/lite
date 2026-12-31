package sync

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	inviteTokenBytes = 32
	inviteTokenLen   = 43 // 32 bytes in unpadded base64url
)

// WellFormedInviteToken returns true if token has the exact base64url shape
// produced by CreateInvite.
func WellFormedInviteToken(token string) bool {
	if len(token) != inviteTokenLen {
		return false
	}
	for i := range len(token) {
		c := token[i]
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_'
		if !ok {
			return false
		}
	}
	return true
}

func newInviteToken() string {
	b := make([]byte, inviteTokenBytes)
	_, _ = rand.Read(b) // crypto/rand.Read never fails
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func orderedPair(a, b uuid.UUID) (uuid.UUID, uuid.UUID) {
	if bytes.Compare(a[:], b[:]) <= 0 {
		return a, b
	}
	return b, a
}

// CreateInvite creates a single-use friend invite valid for 7 days.
// Only the SHA-256 hash of the token is stored.
func (s *Service) CreateInvite(ctx context.Context, inviterID uuid.UUID, origin string) (FriendInvite, error) {
	token := newInviteToken()
	now := s.now().UTC().Truncate(time.Millisecond)
	expiresAt := now.Add(FriendInviteTTL)

	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		if err := setLocalStatementTimeout(ctx, tx); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO invites (token_hash, inviter_id, created_at, expires_at)
			 VALUES ($1, $2, $3, $4)`,
			hashToken(token), inviterID, now, expiresAt)
		return err
	})
	if err != nil {
		return FriendInvite{}, err
	}

	inviteURL := strings.TrimRight(origin, "/") + "/i/" + token
	return FriendInvite{
		Token:     token,
		URL:       inviteURL,
		ExpiresAt: Timestamp(expiresAt),
	}, nil
}

// GetInvite returns who made a friend invite, so the app can name them before
// the caller accepts. Errors match AcceptInvite: unknown is ErrInviteNotFound,
// expired or used by someone else is ErrInviteExpired.
func (s *Service) GetInvite(ctx context.Context, callerID uuid.UUID, token string) (InvitePreview, error) {
	if !WellFormedInviteToken(token) {
		return InvitePreview{}, ErrInviteNotFound
	}
	var inviter FriendInfo
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := setLocalStatementTimeout(ctx, tx); err != nil {
			return err
		}
		var inviterID uuid.UUID
		var expiresAt time.Time
		var acceptedBy *uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT inviter_id, expires_at, accepted_by FROM invites WHERE token_hash = $1`,
			hashToken(token)).Scan(&inviterID, &expiresAt, &acceptedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInviteNotFound
		}
		if err != nil {
			return err
		}
		if !s.now().UTC().Before(expiresAt) || (acceptedBy != nil && *acceptedBy != callerID) {
			return ErrInviteExpired
		}
		inviter, err = loadFriendInfo(ctx, tx, inviterID)
		return err
	})
	if err != nil {
		return InvitePreview{}, err
	}
	return InvitePreview{Inviter: inviter}, nil
}

// AcceptInvite redeems a friend invite in a READ COMMITTED transaction so
// concurrent retries from the same caller see the committed accepted_by and
// answer 200 idempotently.
func (s *Service) AcceptInvite(ctx context.Context, callerID uuid.UUID, token string) (AcceptInviteResponse, error) {
	if !WellFormedInviteToken(token) {
		return AcceptInviteResponse{}, ErrInviteNotFound
	}
	tokenHash := hashToken(token)

	var friend FriendInfo
	var createdFriendship bool
	var u1Rev int64

	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		if err := setLocalStatementTimeout(ctx, tx); err != nil {
			return err
		}

		// 1. Look up invite. Unknown is 404, past expiresAt is 410, self is 400.
		var inviterID uuid.UUID
		var expiresAt time.Time
		var acceptedBy *uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT inviter_id, expires_at, accepted_by FROM invites WHERE token_hash = $1`,
			tokenHash).Scan(&inviterID, &expiresAt, &acceptedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInviteNotFound
		}
		if err != nil {
			return err
		}

		now := s.now().UTC().Truncate(time.Millisecond)
		if !now.Before(expiresAt) {
			return ErrInviteExpired
		}
		if inviterID == callerID {
			return ErrSelfInvite
		}

		// 2. Idempotent retry if caller already accepted this invite.
		if acceptedBy != nil && *acceptedBy == callerID {
			f, err := loadFriendInfo(ctx, tx, inviterID)
			if err != nil {
				return err
			}
			friend = f
			return nil
		}
		if acceptedBy != nil {
			return ErrInviteExpired
		}

		// 3. Claim invite atomically.
		tag, err := tx.Exec(ctx,
			`UPDATE invites SET accepted_by = $2, accepted_at = $3
			 WHERE token_hash = $1 AND accepted_by IS NULL`,
			tokenHash, callerID, now)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			// READ COMMITTED lets us see whoever won the race.
			var winner *uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT accepted_by FROM invites WHERE token_hash = $1`, tokenHash).Scan(&winner); err != nil {
				return err
			}
			if winner != nil && *winner == callerID {
				f, err := loadFriendInfo(ctx, tx, inviterID)
				if err != nil {
					return err
				}
				friend = f
				return nil
			}
			return ErrInviteExpired
		}

		// 4. Create and lock both users' sync_state rows in user ID order.
		u1, u2 := orderedPair(callerID, inviterID)
		if _, err := tx.Exec(ctx,
			`INSERT INTO sync_state (user_id, rev) VALUES ($1, 0), ($2, 0) ON CONFLICT (user_id) DO NOTHING`,
			u1, u2); err != nil {
			return err
		}
		lockRows, err := tx.Query(ctx,
			`SELECT user_id FROM sync_state WHERE user_id IN ($1, $2) ORDER BY user_id FOR UPDATE`,
			u1, u2)
		if err != nil {
			return err
		}
		for lockRows.Next() {
		}
		if err := lockRows.Err(); err != nil {
			return err
		}

		// 5. Reject if already friends (rolling back leaves the invite unused).
		var one int
		err = tx.QueryRow(ctx,
			`SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
			callerID, inviterID).Scan(&one)
		if err == nil {
			return ErrAlreadyFriends
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		// Cap friendships per user so pull cursors stay strictly within MaxCursorBytes.
		countRows, err := tx.Query(ctx,
			`SELECT count(*) FROM friendships WHERE user_id IN ($1, $2) GROUP BY user_id`,
			u1, u2)
		if err != nil {
			return err
		}
		for countRows.Next() {
			var n int
			if err := countRows.Scan(&n); err != nil {
				countRows.Close()
				return err
			}
			if n >= MaxFriends {
				countRows.Close()
				return ErrFriendLimitReached
			}
		}
		if err := countRows.Err(); err != nil {
			return err
		}

		// 6. Insert both friendship rows and bump each user's rev once. Each row
		// notes where the friend's stream stood, so the new friend never gets
		// tombstones from before. friend_rev itself doesn't move, or other
		// friends would see that something happened.
		if _, err := tx.Exec(ctx,
			`INSERT INTO friendships (user_id, friend_id, created_at, since_rev, invited)
			 SELECT v.a, v.b, $3, s.friend_rev, v.a = $2
			 FROM (VALUES ($1::uuid, $2::uuid), ($2, $1)) AS v (a, b)
			 JOIN sync_state s ON s.user_id = v.b`,
			callerID, inviterID, now); err != nil {
			return err
		}
		revRows, err := tx.Query(ctx,
			`UPDATE sync_state SET rev = rev + 1 WHERE user_id IN ($1, $2) RETURNING user_id, rev`,
			u1, u2)
		if err != nil {
			return err
		}
		for revRows.Next() {
			var uid uuid.UUID
			var rev int64
			if err := revRows.Scan(&uid, &rev); err != nil {
				revRows.Close()
				return err
			}
			if uid == u1 {
				u1Rev = rev
			}
		}
		if err := revRows.Err(); err != nil {
			return err
		}

		f, err := loadFriendInfo(ctx, tx, inviterID)
		if err != nil {
			return err
		}
		friend = f
		createdFriendship = true
		return nil
	})
	if err != nil {
		return AcceptInviteResponse{}, err
	}

	if createdFriendship {
		s.RecordJoined(callerID, friend.UserID)
	}
	if createdFriendship && s.notifier != nil {
		s.notifier.SetFriend(callerID, friend.UserID, true, u1Rev)
		s.notifier.NotifyFriendship(callerID, friend.UserID)
	}
	return AcceptInviteResponse{Friend: friend}, nil
}

func loadFriendInfo(ctx context.Context, tx pgx.Tx, userID uuid.UUID) (FriendInfo, error) {
	var displayName string
	err := tx.QueryRow(ctx,
		`SELECT COALESCE(p.display_name, u.username)
		 FROM users u LEFT JOIN profiles p ON p.user_id = u.id
		 WHERE u.id = $1`, userID).Scan(&displayName)
	if err != nil {
		return FriendInfo{}, err
	}
	return FriendInfo{UserID: userID, DisplayName: displayName}, nil
}

// Unfriend removes a mutual friendship and everything either user wrote on the
// other's workouts, and bumps the counters so both users' devices and their
// remaining friends pull the workouts without it.
func (s *Service) Unfriend(ctx context.Context, callerID, friendID uuid.UUID) error {
	if callerID == friendID {
		return ErrNotFriends
	}

	var u1Rev int64
	var friendsSee []uuid.UUID // users whose other friends lose something
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		if err := setLocalStatementTimeout(ctx, tx); err != nil {
			return err
		}

		// Quick existence check before touching sync_state (avoids FK errors on unknown UUIDs).
		var one int
		err := tx.QueryRow(ctx,
			`SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
			callerID, friendID).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFriends
		}
		if err != nil {
			return err
		}

		// Lock both users' sync_state rows in user ID order to avoid deadlocks with
		// concurrent unfriends, invite accepts, and pushes.
		u1, u2 := orderedPair(callerID, friendID)
		if _, err := tx.Exec(ctx,
			`INSERT INTO sync_state (user_id, rev) VALUES ($1, 0), ($2, 0) ON CONFLICT (user_id) DO NOTHING`,
			u1, u2); err != nil {
			return err
		}
		lockRows, err := tx.Query(ctx,
			`SELECT user_id FROM sync_state WHERE user_id IN ($1, $2) ORDER BY user_id FOR UPDATE`,
			u1, u2)
		if err != nil {
			return err
		}
		for lockRows.Next() {
		}
		if err := lockRows.Err(); err != nil {
			return err
		}

		// Delete both friendship rows. Re-check RowsAffected in case a concurrent
		// unfriend already removed them while we waited for the lock.
		tag, err := tx.Exec(ctx,
			`DELETE FROM friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
			callerID, friendID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFriends
		}

		// Both counters move even if neither wrote anything, so both users'
		// devices pull the new owners list.
		if _, err := tx.Exec(ctx, `UPDATE sync_state SET rev = rev + 1 WHERE user_id IN ($1, $2)`, u1, u2); err != nil {
			return err
		}
		now := s.now().UTC().Truncate(time.Millisecond)
		for _, u := range []uuid.UUID{u1, u2} {
			other := u2
			if u == u2 {
				other = u1
			}
			rev, sees, err := removeSocialBy(ctx, tx, other, u, now)
			if err != nil {
				return err
			}
			if u == u1 {
				u1Rev = rev
			}
			if sees {
				friendsSee = append(friendsSee, u)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}

	if s.notifier != nil {
		s.notifier.SetFriend(callerID, friendID, false, u1Rev)
		s.notifier.NotifyUnfriend(callerID, friendID)
		for _, u := range friendsSee {
			s.notifier.NotifyPush(u, uuid.Nil, true)
		}
	}
	return nil
}

// removeSocialBy removes every reaction and comment by author on owner's
// workouts, and moves owner's counters so those workouts are sent again. The
// caller holds both sync_state locks and has bumped both revs. It returns
// owner's new rev and whether owner's friends could see any of what's gone.
//
// Pull never splits one counter value across pages, so each WorkoutChunkSize
// workouts get their own.
func removeSocialBy(ctx context.Context, tx pgx.Tx, author, owner uuid.UUID, now time.Time) (int64, bool, error) {
	var rev, friendRev, authorRev int64
	if err := tx.QueryRow(ctx,
		`SELECT o.rev, o.friend_rev, a.rev FROM sync_state o, sync_state a WHERE o.user_id = $1 AND a.user_id = $2`,
		owner, author).Scan(&rev, &friendRev, &authorRev); err != nil {
		return 0, false, err
	}
	// reactions.rev is the author's: clients before ProtocolSocial read their
	// own reactions by it.
	rows, err := tx.Query(ctx,
		`WITH gone AS (
		   UPDATE reactions SET removed = true, rev = $3, updated_at = $4
		   WHERE owner_id = $1 AND target_owner_id = $2 AND NOT removed RETURNING workout_id
		 ), gone_workout AS (
		   UPDATE workout_reactions SET removed = true, updated_at = $4
		   WHERE owner_id = $1 AND target_owner_id = $2 AND NOT removed RETURNING workout_id
		 ), gone_comment AS (
		   UPDATE comments SET deleted = true, text = ''
		   WHERE owner_id = $1 AND target_owner_id = $2 AND NOT deleted RETURNING workout_id
		 )
		 SELECT id, NOT private FROM workouts
		 WHERE NOT deleted AND id IN (
		   SELECT workout_id FROM gone UNION SELECT workout_id FROM gone_workout UNION SELECT workout_id FROM gone_comment)
		 ORDER BY id`,
		author, owner, authorRev, now)
	if err != nil {
		return 0, false, err
	}
	var all, visible []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		var vis bool
		if err := rows.Scan(&id, &vis); err != nil {
			rows.Close()
			return 0, false, err
		}
		all = append(all, id)
		if vis {
			visible = append(visible, id)
		}
	}
	if err := rows.Err(); err != nil {
		return 0, false, err
	}

	b := &pgx.Batch{}
	for chunk := range slices.Chunk(all, WorkoutChunkSize) {
		rev++
		b.Queue(`UPDATE workouts SET rev = $1 WHERE id = ANY($2)`, rev, chunk)
	}
	for chunk := range slices.Chunk(visible, WorkoutChunkSize) {
		friendRev++
		b.Queue(`UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)`, friendRev, chunk)
	}
	b.Queue(`UPDATE sync_state SET rev = $1, friend_rev = $2 WHERE user_id = $3`, rev, friendRev, owner)
	return rev, len(visible) > 0, execBatch(ctx, tx, b)
}

// PurgeAppliedOps deletes applied_ops rows older than olderThan.
func (s *Service) PurgeAppliedOps(ctx context.Context, olderThan time.Duration) (int64, error) {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM applied_ops WHERE created_at < now() - make_interval(secs => $1)`,
		olderThan.Seconds())
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
