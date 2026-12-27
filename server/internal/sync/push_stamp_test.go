package sync

import (
	"context"
	"encoding/json"
	"log/slog"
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

func TestStampBucketsAndSafeguards(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	me := uuid.Must(uuid.NewV7())
	friend := uuid.Must(uuid.NewV7())
	friend2 := uuid.Must(uuid.NewV7())

	workoutSQLs := func(b *pgx.Batch) []string {
		var out []string
		for _, q := range b.QueuedQueries {
			if strings.HasPrefix(q.SQL, "UPDATE workouts") {
				out = append(out, q.SQL)
			}
		}
		return out
	}

	counterUpdates := func(b *pgx.Batch) map[uuid.UUID]counters {
		out := map[uuid.UUID]counters{}
		for _, q := range b.QueuedQueries {
			if strings.HasPrefix(q.SQL, "UPDATE sync_state") {
				out[q.Arguments[2].(uuid.UUID)] = counters{
					rev:       q.Arguments[0].(int64),
					friendRev: q.Arguments[1].(int64),
				}
			}
		}
		return out
	}

	t.Run("set push on visible workout issues one combined update", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 5, friendRev: 3}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, wasVisible: true}

		b := &pgx.Batch{}
		res := st.stamp(me, now, map[uuid.UUID]struct{}{wid: {}}, false, b)

		sqls := workoutSQLs(b)
		if len(sqls) != 1 || !strings.Contains(sqls[0], "rev = $1, updated_at = $2, friend_rev = $3") {
			t.Fatalf("got workout SQLs %v, want 1 combined rev+updated_at+friend_rev update", sqls)
		}
		var workoutRev int64
		for _, q := range b.QueuedQueries {
			if strings.HasPrefix(q.SQL, "UPDATE workouts") {
				workoutRev = q.Arguments[0].(int64)
			}
		}
		if !res.toFriends || workoutRev != 6 {
			t.Fatalf("res=%+v workoutRev=%d, want workoutRev=6 toFriends=true", res, workoutRev)
		}
		cs := counterUpdates(b)
		if cs[me] != (counters{rev: 6, friendRev: 4}) {
			t.Fatalf("caller counters=%+v, want {6 4}", cs[me])
		}
	})

	t.Run("set push on private workout updates rev and updated_at only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 5, friendRev: 3}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, private: true, wasVisible: false}

		b := &pgx.Batch{}
		res := st.stamp(me, now, map[uuid.UUID]struct{}{wid: {}}, false, b)

		sqls := workoutSQLs(b)
		if len(sqls) != 1 || strings.Contains(sqls[0], "friend_rev") || !strings.Contains(sqls[0], "updated_at") {
			t.Fatalf("got workout SQLs %v, want 1 rev+updated_at update", sqls)
		}
		if res.toFriends {
			t.Fatalf("toFriends=true, want false")
		}
		cs := counterUpdates(b)
		if cs[me] != (counters{rev: 6, friendRev: 3}) {
			t.Fatalf("caller counters=%+v, want {6 3}", cs[me])
		}
	})

	t.Run("new visible workout plus sets updates friend_rev only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 1, friendRev: 1}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, wasVisible: false, changed: true}

		b := &pgx.Batch{}
		res := st.stamp(me, now, map[uuid.UUID]struct{}{wid: {}}, false, b)

		sqls := workoutSQLs(b)
		if len(sqls) != 1 || sqls[0] != "UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)" {
			t.Fatalf("got workout SQLs %v, want 1 friend_rev-only update", sqls)
		}
		if !res.toFriends {
			t.Fatalf("toFriends=false, want true")
		}
	})

	t.Run("new private workout plus sets issues zero workout updates", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 1, friendRev: 1}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, private: true, wasVisible: false, changed: true}

		b := &pgx.Batch{}
		res := st.stamp(me, now, map[uuid.UUID]struct{}{wid: {}}, false, b)

		if sqls := workoutSQLs(b); len(sqls) != 0 {
			t.Fatalf("got workout SQLs %v, want 0", sqls)
		}
		if res.toFriends {
			t.Fatalf("toFriends=true, want false")
		}
	})

	t.Run("create and delete in same batch issues zero workout updates", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 1, friendRev: 1}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, deleted: true, wasVisible: false, changed: true}

		b := &pgx.Batch{}
		res := st.stamp(me, now, map[uuid.UUID]struct{}{wid: {}}, false, b)

		if sqls := workoutSQLs(b); len(sqls) != 0 {
			t.Fatalf("got workout SQLs %v, want 0", sqls)
		}
		if res.toFriends {
			t.Fatalf("toFriends=true, want false")
		}
	})

	t.Run("delete existing visible workout updates friend_rev only", func(t *testing.T) {
		wid := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 4, friendRev: 4}
		st.workouts[wid] = &workoutState{id: wid, ownerID: me, deleted: true, wasVisible: true, changed: true}

		b := &pgx.Batch{}
		res := st.stamp(me, now, nil, false, b)

		sqls := workoutSQLs(b)
		if len(sqls) != 1 || sqls[0] != "UPDATE workouts SET friend_rev = $1 WHERE id = ANY($2)" {
			t.Fatalf("got workout SQLs %v, want 1 friend_rev-only update", sqls)
		}
		if !res.toFriends {
			t.Fatalf("toFriends=false, want true")
		}
	})

	t.Run("social-only on own visible and private workouts never touches updated_at", func(t *testing.T) {
		wVis := uuid.Must(uuid.NewV7())
		wPriv := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 10, friendRev: 7}
		st.workouts[wVis] = &workoutState{id: wVis, ownerID: me, wasVisible: true}
		st.workouts[wPriv] = &workoutState{id: wPriv, ownerID: me, private: true, wasVisible: false}
		st.socialWorkouts[wVis] = struct{}{}
		st.socialWorkouts[wPriv] = struct{}{}

		b := &pgx.Batch{}
		res := st.stamp(me, now, nil, false, b)

		sqls := workoutSQLs(b)
		if len(sqls) != 2 {
			t.Fatalf("got %d workout SQLs %v, want 2", len(sqls), sqls)
		}
		for _, s := range sqls {
			if strings.Contains(s, "updated_at") {
				t.Fatalf("social-only update touched updated_at: %s", s)
			}
		}
		if !res.toFriends {
			t.Fatalf("toFriends=false, want true")
		}
	})

	t.Run("private friend workout still enters res.others and bumps rev only", func(t *testing.T) {
		wPriv := uuid.Must(uuid.NewV7())
		wVis := uuid.Must(uuid.NewV7())
		st := newPushState()
		st.counters[me] = counters{rev: 2, friendRev: 1}
		st.counters[friend] = counters{rev: 9, friendRev: 4}
		st.counters[friend2] = counters{rev: 12, friendRev: 8}
		st.workouts[wPriv] = &workoutState{id: wPriv, ownerID: friend, private: true, wasVisible: false}
		st.workouts[wVis] = &workoutState{id: wVis, ownerID: friend2, private: false, wasVisible: true}
		st.socialWorkouts[wPriv] = struct{}{}
		st.socialWorkouts[wVis] = struct{}{}

		b := &pgx.Batch{}
		res := st.stamp(me, now, nil, false, b)

		if res.toFriends {
			t.Fatalf("toFriends=true, want false")
		}
		if friendsSee, ok := res.others[friend]; !ok || friendsSee {
			t.Fatalf("res.others[friend]=(%v, %v), want (false, true)", friendsSee, ok)
		}
		if friendsSee, ok := res.others[friend2]; !ok || !friendsSee {
			t.Fatalf("res.others[friend2]=(%v, %v), want (true, true)", friendsSee, ok)
		}
		for _, s := range workoutSQLs(b) {
			if strings.Contains(s, "updated_at") {
				t.Fatalf("friend social update touched updated_at: %s", s)
			}
		}
		cs := counterUpdates(b)
		if cs[friend] != (counters{rev: 10, friendRev: 4}) {
			t.Fatalf("friend counters=%+v, want {10 4}", cs[friend])
		}
		if cs[friend2] != (counters{rev: 13, friendRev: 9}) {
			t.Fatalf("friend2 counters=%+v, want {13 9}", cs[friend2])
		}
	})

	t.Run("sharedEdits sets toFriends even without friend-visible workouts", func(t *testing.T) {
		st := newPushState()
		st.counters[me] = counters{rev: 3, friendRev: 2}
		b := &pgx.Batch{}
		res := st.stamp(me, now, nil, true, b)
		if !res.toFriends {
			t.Fatalf("toFriends=false, want true")
		}
		cs := counterUpdates(b)
		if cs[me] != (counters{rev: 4, friendRev: 3}) {
			t.Fatalf("caller counters=%+v, want {4 3}", cs[me])
		}
	})
}

type sqlRecorder struct {
	mu      sync.Mutex
	active  bool
	queries []string
}

func (r *sqlRecorder) reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.active = true
	r.queries = nil
}

func (r *sqlRecorder) stop() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.active = false
	out := append([]string(nil), r.queries...)
	return out
}

func (r *sqlRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	r.mu.Lock()
	if r.active {
		r.queries = append(r.queries, strings.TrimSpace(d.SQL))
	}
	r.mu.Unlock()
	return ctx
}

func (r *sqlRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (r *sqlRecorder) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}

func (r *sqlRecorder) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	r.mu.Lock()
	if r.active {
		r.queries = append(r.queries, strings.TrimSpace(d.SQL))
	}
	r.mu.Unlock()
}

func (r *sqlRecorder) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

type stubNotifier struct {
	mu    sync.Mutex
	calls map[uuid.UUID]bool
}

func (n *stubNotifier) NotifyPush(ownerID, _ uuid.UUID, toFriends bool) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.calls == nil {
		n.calls = map[uuid.UUID]bool{}
	}
	n.calls[ownerID] = n.calls[ownerID] || toFriends
}

func (n *stubNotifier) SetFriend(_, _ uuid.UUID, _ bool, _ int64) {}
func (n *stubNotifier) NotifyFriendship(_, _ uuid.UUID)           {}
func (n *stubNotifier) NotifyUnfriend(_, _ uuid.UUID)             {}

func (n *stubNotifier) take() map[uuid.UUID]bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := n.calls
	n.calls = map[uuid.UUID]bool{}
	return out
}

func countPrefix(queries []string, prefix string) int {
	n := 0
	for _, q := range queries {
		if strings.HasPrefix(q, prefix) {
			n++
		}
	}
	return n
}

func mustRawOp(t *testing.T, opID uuid.UUID, entity string, id uuid.UUID, kind string, fields map[string]any) RawOp {
	t.Helper()
	eb, err := json.Marshal(entity)
	if err != nil {
		t.Fatal(err)
	}
	ib, err := json.Marshal(id.String())
	if err != nil {
		t.Fatal(err)
	}
	kb, err := json.Marshal(kind)
	if err != nil {
		t.Fatal(err)
	}
	op := RawOp{OpID: opID, Entity: eb, ID: ib, Kind: kb}
	if fields != nil {
		fb, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		op.Fields = fb
		op.HasFld = true
	}
	return op
}

func setupPushTestDB(t *testing.T) (*pgxpool.Pool, *Service, *sqlRecorder, *stubNotifier, *time.Time) {
	t.Helper()
	t.Parallel()
	url := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	basePool, err := db.Open(ctx, url, log)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, basePool, log); err != nil {
		basePool.Close()
		t.Fatal(err)
	}
	rec := &sqlRecorder{}
	cfg := basePool.Config()
	cfg.ConnConfig.Tracer = rec
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	basePool.Close()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	notif := &stubNotifier{}
	svc := New(pool, Options{
		Notifier: notif,
		Now:      func() time.Time { return now },
	})
	return pool, svc, rec, notif, &now
}

func seedTestUser(t *testing.T, ctx context.Context, pool *pgxpool.Pool, name string) (uuid.UUID, uuid.UUID) {
	t.Helper()
	uid := uuid.Must(uuid.NewV7())
	did := uuid.Must(uuid.NewV7())
	_, err := pool.Exec(ctx,
		`INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, 'test-hash', now())`,
		uid, name)
	if err != nil {
		t.Fatal(err)
	}
	return uid, did
}

func makeFriends(t *testing.T, ctx context.Context, pool *pgxpool.Pool, a, b uuid.UUID) {
	t.Helper()
	_, err := pool.Exec(ctx,
		`INSERT INTO friendships (user_id, friend_id, created_at) VALUES ($1, $2, now()), ($2, $1, now())`,
		a, b)
	if err != nil {
		t.Fatal(err)
	}
}

func TestPushStampIntegration(t *testing.T) {
	pool, svc, rec, notif, now := setupPushTestDB(t)
	ctx := context.Background()

	alice, aliceDev := seedTestUser(t, ctx, pool, "alice")
	bob, bobDev := seedTestUser(t, ctx, pool, "bob")
	makeFriends(t, ctx, pool, alice, bob)

	exID := uuid.Must(uuid.NewV7())
	wid := uuid.Must(uuid.NewV7())
	eid := uuid.Must(uuid.NewV7())
	sid1 := uuid.Must(uuid.NewV7())
	sid2 := uuid.Must(uuid.NewV7())

	// 1. New workout + entry + 2 sets in one push:
	// exactly 1 UPDATE workouts (friend_rev only) and 1 INSERT INTO applied_ops.
	t0 := *now
	rec.reset()
	resp, err := svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, wid, KindUpsert, map[string]any{
			"title": "Morning", "startedAt": t0.Format(time.RFC3339),
		}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityExerciseEntry, eid, KindUpsert, map[string]any{
			"workoutId": wid, "exerciseId": exID, "position": 0,
		}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntitySet, sid1, KindUpsert, map[string]any{
			"workoutId": wid, "entryId": eid, "position": 0, "completedAt": t0.Format(time.RFC3339),
		}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntitySet, sid2, KindUpsert, map[string]any{
			"workoutId": wid, "entryId": eid, "position": 1, "completedAt": t0.Format(time.RFC3339),
		}),
	})
	qs := rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range resp.Results {
		if r.Status != "applied" {
			t.Fatalf("new workout push op %s: %+v", r.OpID, r)
		}
	}
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("new workout+sets ran %d UPDATE workouts, want 1: %v", n, qs)
	}
	if n := countPrefix(qs, "INSERT INTO applied_ops"); n != 1 {
		t.Fatalf("new workout+sets ran %d INSERT INTO applied_ops, want 1", n)
	}

	var wRev int64
	var wFriendRev *int64
	var wUpdatedAt time.Time
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if wRev != resp.Rev || wFriendRev == nil || !wUpdatedAt.Equal(t0) {
		t.Fatalf("after create: rev=%d friend_rev=%v updated_at=%v", wRev, wFriendRev, wUpdatedAt)
	}

	// 2. Set push on existing visible workout:
	// exactly 1 UPDATE workouts (combined rev, updated_at, friend_rev) and 1 INSERT INTO applied_ops.
	*now = t0.Add(5 * time.Minute)
	t1 := *now
	sid3 := uuid.Must(uuid.NewV7())
	rec.reset()
	resp, err = svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntitySet, sid3, KindUpsert, map[string]any{
			"workoutId": wid, "entryId": eid, "position": 2, "completedAt": t1.Format(time.RFC3339),
		}),
	})
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("set push: %+v", resp.Results[0])
	}
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("set push ran %d UPDATE workouts, want 1: %v", n, qs)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if wRev != resp.Rev || wFriendRev == nil || !wUpdatedAt.Equal(t1) {
		t.Fatalf("after set push: rev=%d friend_rev=%v updated_at=%v", wRev, wFriendRev, wUpdatedAt)
	}

	// 3. Social-only comment on own workout leaves updated_at untouched.
	*now = t1.Add(10 * time.Minute)
	ownCommentID := uuid.Must(uuid.NewV7())
	rec.reset()
	resp, err = svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityComment, ownCommentID, KindUpsert, map[string]any{
			"workoutId": wid, "text": "felt good",
		}),
	})
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("own comment push: %+v", resp.Results[0])
	}
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("own comment push ran %d UPDATE workouts, want 1", n)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if wRev != resp.Rev || !wUpdatedAt.Equal(t1) {
		t.Fatalf("own social op changed updated_at or missed rev: rev=%d updated_at=%v want=%v", wRev, wUpdatedAt, t1)
	}

	// 4. Friend reacts to alice's visible workout: 1 UPDATE workouts, updated_at untouched.
	*now = t1.Add(20 * time.Minute)
	rxID := WorkoutReactionID(bob, wid)
	rec.reset()
	resp, err = svc.Push(ctx, bob, bobDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityReaction, rxID, KindUpsert, map[string]any{
			"workoutId": wid, "emoji": "🔥", "removed": false,
		}),
	})
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("friend reaction push: %+v", resp.Results[0])
	}
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("friend reaction ran %d UPDATE workouts, want 1", n)
	}
	prevFriendRev := *wFriendRev
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if !wUpdatedAt.Equal(t1) || *wFriendRev <= prevFriendRev {
		t.Fatalf("friend reaction bad state: friend_rev=%d (prev %d) updated_at=%v want=%v", *wFriendRev, prevFriendRev, wUpdatedAt, t1)
	}

	// 5. Alice makes workout private, then Bob removes his reaction:
	// Alice's rev bumps, Alice's friend_rev and updated_at stay unchanged, and
	// NotifyPush tells Alice with toFriends=false.
	*now = t1.Add(30 * time.Minute)
	t2 := *now
	if _, err := svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, wid, KindUpsert, map[string]any{"private": true}),
	}); err != nil {
		t.Fatal(err)
	}
	var aliceRevBefore, aliceFriendRevBefore int64
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevBefore, &aliceFriendRevBefore); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT friend_rev FROM workouts WHERE id = $1`, wid).Scan(&wFriendRev); err != nil {
		t.Fatal(err)
	}
	wFriendRevBeforeUnreact := *wFriendRev
	notif.take()

	*now = t2.Add(15 * time.Minute)
	rec.reset()
	resp, err = svc.Push(ctx, bob, bobDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityReaction, rxID, KindUpsert, map[string]any{"removed": true}),
	})
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("un-react on private workout: %+v", resp.Results[0])
	}
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("un-react ran %d UPDATE workouts, want 1", n)
	}
	var aliceRevAfter, aliceFriendRevAfter int64
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevAfter, &aliceFriendRevAfter); err != nil {
		t.Fatal(err)
	}
	if aliceRevAfter != aliceRevBefore+1 || aliceFriendRevAfter != aliceFriendRevBefore {
		t.Fatalf("alice sync_state after un-react: (%d, %d), want (%d, %d)",
			aliceRevAfter, aliceFriendRevAfter, aliceRevBefore+1, aliceFriendRevBefore)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if wRev != aliceRevAfter || *wFriendRev != wFriendRevBeforeUnreact || !wUpdatedAt.Equal(t2) {
		t.Fatalf("workout after private un-react: rev=%d friend_rev=%d updated_at=%v", wRev, *wFriendRev, wUpdatedAt)
	}
	nCalls := notif.take()
	if toFriends, ok := nCalls[alice]; !ok || toFriends {
		t.Fatalf("NotifyPush for alice = (%v, %v), want (false, true)", toFriends, ok)
	}

	// 6. Create and delete workout in the same batch: friend_rev stays NULL,
	// sync_state.friend_rev unchanged.
	*now = t2.Add(30 * time.Minute)
	t3 := *now
	tempWid := uuid.Must(uuid.NewV7())
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevBefore, &aliceFriendRevBefore); err != nil {
		t.Fatal(err)
	}
	notif.take()
	rec.reset()
	resp, err = svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, tempWid, KindUpsert, map[string]any{
			"title": "Scratch", "startedAt": t3.Format(time.RFC3339),
		}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, tempWid, KindDelete, nil),
	})
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range resp.Results {
		if r.Status != "applied" {
			t.Fatalf("create+delete op: %+v", r)
		}
	}
	// Only the applyDelete UPDATE workouts runs; stamp() adds zero UPDATE workouts.
	if n := countPrefix(qs, "UPDATE workouts"); n != 1 {
		t.Fatalf("create+delete ran %d UPDATE workouts, want 1 (delete only)", n)
	}
	var deleted bool
	var tempFriendRev *int64
	if err := pool.QueryRow(ctx, `SELECT deleted, friend_rev FROM workouts WHERE id = $1`, tempWid).Scan(&deleted, &tempFriendRev); err != nil {
		t.Fatal(err)
	}
	if !deleted || tempFriendRev != nil {
		t.Fatalf("create+delete workout: deleted=%v friend_rev=%v, want true/nil", deleted, tempFriendRev)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevAfter, &aliceFriendRevAfter); err != nil {
		t.Fatal(err)
	}
	if aliceRevAfter != aliceRevBefore+1 || aliceFriendRevAfter != aliceFriendRevBefore {
		t.Fatalf("alice sync_state after create+delete: (%d, %d), want (%d, %d)",
			aliceRevAfter, aliceFriendRevAfter, aliceRevBefore+1, aliceFriendRevBefore)
	}
	if toFriends := notif.take()[alice]; toFriends {
		t.Fatalf("create+delete notified friends, want toFriends=false")
	}
}

func TestPushBulkAppliedOpsIdempotency(t *testing.T) {
	pool, svc, rec, _, now := setupPushTestDB(t)
	ctx := context.Background()
	alice, aliceDev := seedTestUser(t, ctx, pool, "alice")

	// Seed a deleted workout so we can trigger a "deleted" rejection with non-nil deleted_entity/deleted_id.
	delWid := uuid.Must(uuid.NewV7())
	if _, err := svc.Push(ctx, alice, aliceDev, []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, delWid, KindUpsert, map[string]any{
			"title": "To delete", "startedAt": now.Format(time.RFC3339),
		}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, delWid, KindDelete, nil),
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Bulk applied push -> 1 INSERT INTO applied_ops.
	w1, w2 := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	op1, op2 := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	appliedBatch := []RawOp{
		mustRawOp(t, op1, EntityWorkout, w1, KindUpsert, map[string]any{"title": "W1", "startedAt": now.Format(time.RFC3339)}),
		mustRawOp(t, op2, EntityWorkout, w2, KindUpsert, map[string]any{"title": "W2", "startedAt": now.Format(time.RFC3339)}),
	}
	rec.reset()
	resp, err := svc.Push(ctx, alice, aliceDev, appliedBatch)
	qs := rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 1 {
		t.Fatalf("bulk applied ran %d INSERT INTO applied_ops, want 1", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	for _, r := range resp.Results {
		if r.Status != "applied" {
			t.Fatalf("appliedBatch result: %+v", r)
		}
	}

	// 2. All-duplicate replay -> 0 INSERT INTO applied_ops and same rev.
	revAfterApplied := resp.Rev
	rec.reset()
	dupResp, err := svc.Push(ctx, alice, aliceDev, appliedBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 0 {
		t.Fatalf("all-duplicate replay ran %d INSERT INTO applied_ops, want 0", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	if dupResp.Rev != revAfterApplied {
		t.Fatalf("all-duplicate rev=%d, want %d", dupResp.Rev, revAfterApplied)
	}
	for _, r := range dupResp.Results {
		if r.Status != "duplicate" {
			t.Fatalf("all-duplicate status=%s, want duplicate", r.Status)
		}
	}

	// 3. All-rejected push (one "deleted" with deleted_entity+deleted_id, one "invalid" with NULLs).
	rejOpDel := uuid.Must(uuid.NewV7())
	rejOpInv := uuid.Must(uuid.NewV7())
	rejBatch := []RawOp{
		mustRawOp(t, rejOpDel, EntityWorkout, delWid, KindUpsert, map[string]any{"title": "Zombie"}),
		mustRawOp(t, rejOpInv, EntityWorkout, w1, KindUpsert, map[string]any{"bogus": 123}),
	}
	rec.reset()
	rejResp, err := svc.Push(ctx, alice, aliceDev, rejBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 1 {
		t.Fatalf("all-rejected ran %d INSERT INTO applied_ops, want 1", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	if rejResp.Rev != revAfterApplied {
		t.Fatalf("all-rejected bumped rev to %d, want %d", rejResp.Rev, revAfterApplied)
	}
	if rejResp.Results[0].Status != "rejected" || rejResp.Results[0].Code != "deleted" ||
		rejResp.Results[0].DeletedEntity != EntityWorkout || rejResp.Results[0].DeletedID == nil || *rejResp.Results[0].DeletedID != delWid {
		t.Fatalf("deleted rejection mismatch: %+v", rejResp.Results[0])
	}
	if rejResp.Results[1].Status != "rejected" || rejResp.Results[1].Code != "invalid" ||
		rejResp.Results[1].DeletedEntity != "" || rejResp.Results[1].DeletedID != nil {
		t.Fatalf("invalid rejection mismatch: %+v", rejResp.Results[1])
	}

	// Replay all-rejected batch -> 0 INSERT INTO applied_ops, exact same stored rejection metadata.
	rec.reset()
	rejReplay, err := svc.Push(ctx, alice, aliceDev, rejBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 0 {
		t.Fatalf("rejected replay ran %d INSERT INTO applied_ops, want 0", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	if rejReplay.Results[0].Code != "deleted" || rejReplay.Results[0].DeletedEntity != EntityWorkout ||
		rejReplay.Results[0].DeletedID == nil || *rejReplay.Results[0].DeletedID != delWid ||
		rejReplay.Results[0].Message != rejResp.Results[0].Message {
		t.Fatalf("replayed deleted rejection mismatch: %+v vs %+v", rejReplay.Results[0], rejResp.Results[0])
	}
	if rejReplay.Results[1].Code != "invalid" || rejReplay.Results[1].DeletedEntity != "" ||
		rejReplay.Results[1].DeletedID != nil || rejReplay.Results[1].Message != rejResp.Results[1].Message {
		t.Fatalf("replayed invalid rejection mismatch: %+v vs %+v", rejReplay.Results[1], rejResp.Results[1])
	}

	// 4. Mixed applied + rejected + intra-batch duplicates -> exactly 2 INSERT INTO applied_ops.
	w3 := uuid.Must(uuid.NewV7())
	mixApp1, mixApp2, mixRej1 := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	mixBatch := []RawOp{
		mustRawOp(t, mixApp1, EntityWorkout, w3, KindUpsert, map[string]any{"title": "Mix", "startedAt": now.Format(time.RFC3339)}),
		mustRawOp(t, mixApp1, EntityWorkout, w3, KindUpsert, map[string]any{"title": "Dup in batch", "startedAt": now.Format(time.RFC3339)}),
		mustRawOp(t, mixRej1, EntityWorkout, delWid, KindUpsert, map[string]any{"title": "Still deleted"}),
		mustRawOp(t, mixRej1, EntityWorkout, delWid, KindUpsert, map[string]any{"title": "Still deleted dup"}),
		mustRawOp(t, mixApp2, EntityWorkout, w3, KindUpsert, map[string]any{"title": "Mix updated"}),
	}
	rec.reset()
	mixResp, err := svc.Push(ctx, alice, aliceDev, mixBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 2 {
		t.Fatalf("mixed push ran %d INSERT INTO applied_ops, want 2", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	wantStatuses := []string{"applied", "duplicate", "rejected", "rejected", "applied"}
	for i, want := range wantStatuses {
		if mixResp.Results[i].Status != want {
			t.Fatalf("mix[%d] status=%s, want %s (%+v)", i, mixResp.Results[i].Status, want, mixResp.Results[i])
		}
	}

	// Replay mixed batch -> all applied become duplicate, rejected stays rejected, 0 inserts.
	rec.reset()
	mixReplay, err := svc.Push(ctx, alice, aliceDev, mixBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if countPrefix(qs, "INSERT INTO applied_ops") != 0 {
		t.Fatalf("mixed replay ran %d INSERT INTO applied_ops, want 0", countPrefix(qs, "INSERT INTO applied_ops"))
	}
	wantReplay := []string{"duplicate", "duplicate", "rejected", "rejected", "duplicate"}
	for i, want := range wantReplay {
		if mixReplay.Results[i].Status != want {
			t.Fatalf("mixReplay[%d] status=%s, want %s (%+v)", i, mixReplay.Results[i].Status, want, mixReplay.Results[i])
		}
	}

	// 5. A custom exercise edit sends the row writes in an earlier batch than
	// the applied_ops rows. Both kinds of op must still be recorded.
	exID, w4 := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	exBatch := []RawOp{
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityCustomExercise, exID, KindUpsert, map[string]any{"name": "Split squat", "kind": "weightReps"}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, w4, KindUpsert, map[string]any{"title": "W4", "startedAt": now.Format(time.RFC3339)}),
		mustRawOp(t, uuid.Must(uuid.NewV7()), EntityWorkout, delWid, KindUpsert, map[string]any{"title": "Still deleted"}),
	}
	rec.reset()
	exResp, err := svc.Push(ctx, alice, aliceDev, exBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if n := countPrefix(qs, "INSERT INTO applied_ops"); n != 2 {
		t.Fatalf("custom exercise push ran %d INSERT INTO applied_ops, want 2", n)
	}
	for i, want := range []string{"applied", "applied", "rejected"} {
		if exResp.Results[i].Status != want {
			t.Fatalf("custom exercise push[%d] status=%s, want %s (%+v)", i, exResp.Results[i].Status, want, exResp.Results[i])
		}
	}
	for i, op := range exBatch {
		var status string
		var rev *int64
		if err := pool.QueryRow(ctx, `SELECT status, rev FROM applied_ops WHERE user_id = $1 AND op_id = $2`, alice, op.OpID).Scan(&status, &rev); err != nil {
			t.Fatal(err)
		}
		if status != exResp.Results[i].Status {
			t.Fatalf("stored status[%d]=%s, want %s", i, status, exResp.Results[i].Status)
		}
		if status == "applied" && (rev == nil || *rev != exResp.Rev) {
			t.Fatalf("stored rev[%d]=%v, want %d", i, rev, exResp.Rev)
		}
	}
	rec.reset()
	exReplay, err := svc.Push(ctx, alice, aliceDev, exBatch)
	qs = rec.stop()
	if err != nil {
		t.Fatal(err)
	}
	if n := countPrefix(qs, "INSERT INTO applied_ops"); n != 0 {
		t.Fatalf("custom exercise replay ran %d INSERT INTO applied_ops, want 0", n)
	}
	if exReplay.Rev != exResp.Rev {
		t.Fatalf("custom exercise replay rev=%d, want %d", exReplay.Rev, exResp.Rev)
	}
	for i, want := range []string{"duplicate", "duplicate", "rejected"} {
		if exReplay.Results[i].Status != want {
			t.Fatalf("custom exercise replay[%d] status=%s, want %s", i, exReplay.Results[i].Status, want)
		}
	}
}
