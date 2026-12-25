package sync

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestStampBucketsAndSafeguards(t *testing.T) {
	t.Parallel()

	userID := uuid.Must(uuid.NewV7())
	friendID := uuid.Must(uuid.NewV7())
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

	workoutUpdates := func(b *pgx.Batch) []*pgx.QueuedQuery {
		var out []*pgx.QueuedQuery
		for _, q := range b.QueuedQueries {
			if strings.HasPrefix(q.SQL, "UPDATE workouts ") {
				out = append(out, q)
			}
		}
		return out
	}

	counterUpdates := func(b *pgx.Batch) map[uuid.UUID]counters {
		out := map[uuid.UUID]counters{}
		for _, q := range b.QueuedQueries {
			if strings.HasPrefix(q.SQL, "UPDATE sync_state ") {
				owner := q.Arguments[2].(uuid.UUID)
				out[owner] = counters{
					rev:       q.Arguments[0].(int64),
					friendRev: q.Arguments[1].(int64),
				}
			}
		}
		return out
	}

	t.Run("set push on visible workout writes one combined update", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, wasVisible: true}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, map[uuid.UUID]struct{}{wid: {}}, false, b)
		if !res.toFriends || res.rev != 11 {
			t.Fatalf("res = %+v, want rev=11 toFriends=true", res)
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 {
			t.Fatalf("got %d workout updates, want 1: %+v", len(updates), updates)
		}
		if updates[0].SQL != `UPDATE workouts SET rev = $1, updated_at = $2, friend_rev = $3 WHERE id = ANY($4)` {
			t.Fatalf("unexpected SQL: %s", updates[0].SQL)
		}
		cs := counterUpdates(b)
		if cs[userID] != (counters{rev: 11, friendRev: 6}) {
			t.Fatalf("sync_state = %+v, want rev=11 friendRev=6", cs[userID])
		}
	})

	t.Run("set push on private workout writes rev and updated_at only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, private: true, wasVisible: false}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, map[uuid.UUID]struct{}{wid: {}}, false, b)
		if res.toFriends {
			t.Fatalf("res.toFriends = true, want false")
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET rev = $1, updated_at = $2 WHERE id = ANY($3)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
		cs := counterUpdates(b)
		if cs[userID] != (counters{rev: 11, friendRev: 5}) {
			t.Fatalf("sync_state = %+v, want rev=11 friendRev=5", cs[userID])
		}
	})

	t.Run("new visible workout plus sets skips rev and updated_at", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, changed: true, wasVisible: false}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, map[uuid.UUID]struct{}{wid: {}}, false, b)
		if !res.toFriends {
			t.Fatalf("res.toFriends = false, want true")
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
	})

	t.Run("create and delete in same batch skips all workout updates", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, deleted: true, changed: true, wasVisible: false}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, map[uuid.UUID]struct{}{wid: {}}, false, b)
		if res.toFriends {
			t.Fatalf("res.toFriends = true, want false")
		}
		if updates := workoutUpdates(b); len(updates) != 0 {
			t.Fatalf("expected 0 workout updates, got %+v", updates)
		}
		cs := counterUpdates(b)
		if cs[userID] != (counters{rev: 11, friendRev: 5}) {
			t.Fatalf("sync_state = %+v, want rev=11 friendRev=5", cs[userID])
		}
	})

	t.Run("delete of previously visible workout sets friend_rev only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, deleted: true, changed: true, wasVisible: true}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, false, b)
		if !res.toFriends {
			t.Fatalf("res.toFriends = false, want true")
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
	})

	t.Run("social-only on own visible workout never touches updated_at", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, wasVisible: true}
		st.socialWorkouts[wid] = struct{}{}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, false, b)
		if !res.toFriends {
			t.Fatalf("res.toFriends = false, want true")
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET rev = $1, friend_rev = $2 WHERE id = ANY($3)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
	})

	t.Run("social-only on own private workout updates rev only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.workouts[wid] = &workoutState{id: wid, ownerID: userID, private: true, wasVisible: false}
		st.socialWorkouts[wid] = struct{}{}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, false, b)
		if res.toFriends {
			t.Fatalf("res.toFriends = true, want false")
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET rev = $1 WHERE id = ANY($2)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
	})

	t.Run("social-only on private friend workout bumps friend rev only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.counters[friendID] = counters{rev: 20, friendRev: 8}
		st.workouts[wid] = &workoutState{id: wid, ownerID: friendID, private: true, wasVisible: false}
		st.socialWorkouts[wid] = struct{}{}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, false, b)
		if res.toFriends {
			t.Fatalf("res.toFriends = true, want false")
		}
		friendsSee, ok := res.others[friendID]
		if !ok || friendsSee {
			t.Fatalf("res.others[%s] = (%v, %v), want (false, true)", friendID, friendsSee, ok)
		}
		updates := workoutUpdates(b)
		if len(updates) != 1 || updates[0].SQL != `UPDATE workouts SET rev = $1 WHERE id = ANY($2)` {
			t.Fatalf("unexpected updates: %+v", updates)
		}
		cs := counterUpdates(b)
		if cs[friendID] != (counters{rev: 21, friendRev: 8}) {
			t.Fatalf("friend sync_state = %+v, want rev=21 friendRev=8", cs[friendID])
		}
	})

	t.Run("social-only on mixed visible and private friend workouts bumps friend_rev too", func(t *testing.T) {
		visW := uuid.Must(uuid.NewV7())
		privW := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		st.counters[friendID] = counters{rev: 20, friendRev: 8}
		st.workouts[visW] = &workoutState{id: visW, ownerID: friendID, private: false, wasVisible: true}
		st.workouts[privW] = &workoutState{id: privW, ownerID: friendID, private: true, wasVisible: false}
		st.socialWorkouts[visW] = struct{}{}
		st.socialWorkouts[privW] = struct{}{}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, false, b)
		if !res.others[friendID] {
			t.Fatalf("res.others[%s] = false, want true", friendID)
		}
		updates := workoutUpdates(b)
		if len(updates) != 2 {
			t.Fatalf("got %d workout updates, want 2: %+v", len(updates), updates)
		}
		cs := counterUpdates(b)
		if cs[friendID] != (counters{rev: 21, friendRev: 9}) {
			t.Fatalf("friend sync_state = %+v, want rev=21 friendRev=9", cs[friendID])
		}
	})

	t.Run("sharedEdits sets toFriends even without visible workouts", func(t *testing.T) {
		st := newPushState()
		st.counters[userID] = counters{rev: 10, friendRev: 5}
		b := &pgx.Batch{}

		res := st.stamp(userID, now, nil, true, b)
		if !res.toFriends {
			t.Fatalf("res.toFriends = false, want true")
		}
		cs := counterUpdates(b)
		if cs[userID] != (counters{rev: 11, friendRev: 6}) {
			t.Fatalf("sync_state = %+v, want rev=11 friendRev=6", cs[userID])
		}
	})
}
