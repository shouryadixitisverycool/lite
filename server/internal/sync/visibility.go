package sync

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// errOwnerNotLocked means a reaction or comment op names a workout whose owner
// Push didn't lock, because the friendship or the workout appeared after it
// looked. The push starts over in a new transaction.
var errOwnerNotLocked = errors.New("workout owner is not locked")

// maxPushAttempts bounds restarts after errOwnerNotLocked. One is enough in
// practice.
const maxPushAttempts = 3

// counters are one user's sync_state row, locked by the push.
type counters struct {
	rev       int64
	friendRev int64
}

// socialOwners returns the friends whose workouts the reaction and comment ops
// touch. It sets the statement timeout, being the first query of its push. It
// runs before any lock is held: a workout's owner never changes, and
// applying the ops checks everything again under the locks.
func socialOwners(ctx context.Context, tx pgx.Tx, userID uuid.UUID, ops []parsedOp) ([]uuid.UUID, error) {
	var workoutIDs, rowIDs []uuid.UUID
	for i := range ops {
		op := &ops[i]
		if op.tooLarge || op.shapeErr != "" || (op.entity != EntityReaction && op.entity != EntityComment) {
			continue
		}
		rowIDs = append(rowIDs, op.id)
		if op.refWorkout != nil {
			workoutIDs = append(workoutIDs, *op.refWorkout)
		}
	}
	if len(rowIDs) == 0 {
		return nil, nil
	}
	b := &pgx.Batch{}
	b.Queue("SET LOCAL statement_timeout = '5000ms'")
	b.Queue(
		// ANY (ARRAY(...)) rather than IN, so every plan looks workouts up by ID.
		`SELECT DISTINCT w.owner_id
		 FROM workouts w JOIN friendships f ON f.user_id = $1 AND f.friend_id = w.owner_id
		 WHERE w.id = ANY (ARRAY(
		   SELECT unnest($2::uuid[])
		   UNION SELECT workout_id FROM reactions WHERE id = ANY($3)
		   UNION SELECT workout_id FROM workout_reactions WHERE id = ANY($3)
		   UNION SELECT workout_id FROM comments WHERE id = ANY($3)))`,
		userID, workoutIDs, rowIDs)
	br := tx.SendBatch(ctx, b)
	defer func() { _ = br.Close() }()
	if _, err := br.Exec(); err != nil {
		return nil, err
	}
	rows, err := br.Query()
	if err != nil {
		return nil, err
	}
	owners, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, err
	}
	return owners, br.Close()
}

// workoutForSocial returns the workout if userID may add a reaction or comment
// to it, and nil if not. Every "no" looks the same to the caller, so it can't be
// used to find out whether a workout is private, deleted or real.
func (st *pushState) workoutForSocial(userID, workoutID uuid.UUID) (*workoutState, error) {
	w, ok := st.workouts[workoutID]
	if !ok || !w.visible() {
		return nil, nil
	}
	if w.ownerID == userID {
		return w, nil
	}
	if _, isFriend := st.friends[w.ownerID]; !isFriend {
		return nil, nil
	}
	if _, locked := st.counters[w.ownerID]; !locked {
		return nil, errOwnerNotLocked
	}
	return w, nil
}

// touchSocial records that the reactions or comments on a workout changed, so
// it's sent again. A deleted workout stays a tombstone.
func (st *pushState) touchSocial(workoutID uuid.UUID) error {
	w, ok := st.workouts[workoutID]
	if !ok || w.deleted {
		return nil
	}
	if _, locked := st.counters[w.ownerID]; !locked {
		return errOwnerNotLocked
	}
	st.socialWorkouts[workoutID] = struct{}{}
	return nil
}

// stampResult says who has something new to pull after a push.
type stampResult struct {
	rev int64 // the caller's new rev
	// toFriends is set if the caller's friends can see the change.
	toFriends bool
	// others are friends whose workouts got a reaction or comment change, and
	// whether their friends can see it.
	others map[uuid.UUID]bool
}

// stamp queues the counter and workout updates that make a push's changes show
// up in pulls. It compares each workout before and after the whole push, so
// a state no one could have pulled never leaves a tombstone.
func (st *pushState) stamp(userID uuid.UUID, now time.Time, touched map[uuid.UUID]struct{}, sharedEdits bool, b *pgx.Batch) stampResult {
	res := stampResult{rev: st.counters[userID].rev + 1, others: map[uuid.UUID]bool{}}

	var ownRevUpdatedFriend, ownRevUpdated, ownFriendOnly []uuid.UUID
	var revByOwner, revFriendByOwner map[uuid.UUID][]uuid.UUID

	for wid, w := range st.workouts {
		_, childChanged := touched[wid]
		_, socialChanged := st.socialWorkouts[wid]

		if w.ownerID != userID {
			if !socialChanged || w.deleted {
				continue
			}
			// Never update updated_at for social ops: a reaction must not make
			// an abandoned workout look live.
			if w.visible() {
				if revFriendByOwner == nil {
					revFriendByOwner = map[uuid.UUID][]uuid.UUID{}
				}
				revFriendByOwner[w.ownerID] = append(revFriendByOwner[w.ownerID], wid)
				res.others[w.ownerID] = true
			} else {
				if revByOwner == nil {
					revByOwner = map[uuid.UUID][]uuid.UUID{}
				}
				revByOwner[w.ownerID] = append(revByOwner[w.ownerID], wid)
				res.others[w.ownerID] = res.others[w.ownerID] || false
			}
			continue
		}

		if !childChanged && !socialChanged && !w.changed {
			continue
		}
		needFriendRev := w.wasVisible || w.visible()
		switch {
		case w.deleted || w.changed:
			// Every path that sets w.changed or w.deleted already wrote rev
			// and updated_at on the workout row.
			if needFriendRev {
				ownFriendOnly = append(ownFriendOnly, wid)
			}
		case childChanged:
			if needFriendRev {
				ownRevUpdatedFriend = append(ownRevUpdatedFriend, wid)
			} else {
				ownRevUpdated = append(ownRevUpdated, wid)
			}
		default:
			// Social-only op on the caller's own workout: bump rev (and
			// friend_rev when visible) without touching updated_at.
			if needFriendRev {
				if revFriendByOwner == nil {
					revFriendByOwner = map[uuid.UUID][]uuid.UUID{}
				}
				revFriendByOwner[userID] = append(revFriendByOwner[userID], wid)
			} else {
				if revByOwner == nil {
					revByOwner = map[uuid.UUID][]uuid.UUID{}
				}
				revByOwner[userID] = append(revByOwner[userID], wid)
			}
		}
	}

	ownFriendRev := st.counters[userID].friendRev + 1
	if len(ownRevUpdatedFriend) > 0 {
		b.Queue(`UPDATE workouts SET rev = $1, updated_at = $2, friend_rev = $3 WHERE id = ANY($4)`,
			res.rev, now, ownFriendRev, ownRevUpdatedFriend)
	}
	if len(ownRevUpdated) > 0 {
		b.Queue(`UPDATE workouts SET rev = $1, updated_at = $2 WHERE id = ANY($3)`,
			res.rev, now, ownRevUpdated)
	}
	if len(ownFriendOnly) > 0 {
		b.Queue(`UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)`,
			ownFriendRev, ownFriendOnly)
	}
	for owner, ids := range revFriendByOwner {
		c := st.counters[owner]
		b.Queue(`UPDATE workouts SET rev = $1, friend_rev = $2 WHERE id = ANY($3)`,
			c.rev+1, c.friendRev+1, ids)
	}
	for owner, ids := range revByOwner {
		b.Queue(`UPDATE workouts SET rev = $1 WHERE id = ANY($2)`,
			st.counters[owner].rev+1, ids)
	}

	res.toFriends = len(ownRevUpdatedFriend) > 0 || len(ownFriendOnly) > 0 || len(revFriendByOwner[userID]) > 0 || sharedEdits
	setCounters := func(owner uuid.UUID, friendsSee bool) {
		c := st.counters[owner]
		c.rev++
		if friendsSee {
			c.friendRev++
		}
		b.Queue(`UPDATE sync_state SET rev = $1, friend_rev = $2 WHERE user_id = $3`, c.rev, c.friendRev, owner)
	}
	setCounters(userID, res.toFriends)
	for owner, friendsSee := range res.others {
		setCounters(owner, friendsSee)
	}
	return res
}

// stampSharedExercises gives new and edited custom exercises that friends can see the
// caller's next friend_rev. It reports whether there were any. Run it after the
// push's other writes.
func stampSharedExercises(ctx context.Context, tx pgx.Tx, ids []uuid.UUID, friendRev int64) (bool, error) {
	if len(ids) == 0 {
		return false, nil
	}
	tag, err := tx.Exec(ctx,
		`UPDATE custom_exercises ce SET friend_rev = $1 WHERE ce.id = ANY($2) AND `+sharedExerciseSQL,
		friendRev, ids)
	return tag.RowsAffected() > 0, err
}

func execBatch(ctx context.Context, tx pgx.Tx, b *pgx.Batch) error {
	if b.Len() == 0 {
		return nil
	}
	return tx.SendBatch(ctx, b).Close()
}
