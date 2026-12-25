package sync_test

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
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

type sqlRecorder struct {
	mu      sync.Mutex
	stmts   []string
	batches int
}

func (r *sqlRecorder) reset() {
	r.mu.Lock()
	r.stmts = nil
	r.batches = 0
	r.mu.Unlock()
}

func (r *sqlRecorder) countPrefix(prefix string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, s := range r.stmts {
		if strings.HasPrefix(strings.TrimSpace(s), prefix) {
			n++
		}
	}
	return n
}

func (r *sqlRecorder) batchCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.batches
}

func (r *sqlRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	r.mu.Lock()
	r.stmts = append(r.stmts, d.SQL)
	r.mu.Unlock()
	return ctx
}
func (r *sqlRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (r *sqlRecorder) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	r.mu.Lock()
	r.batches++
	r.mu.Unlock()
	return ctx
}
func (r *sqlRecorder) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	r.mu.Lock()
	r.stmts = append(r.stmts, d.SQL)
	r.mu.Unlock()
}
func (r *sqlRecorder) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

type stubNotifier struct {
	mu    sync.Mutex
	calls map[uuid.UUID]bool
}

func (n *stubNotifier) NotifyPush(ownerID, _ uuid.UUID, toFriends bool) {
	n.mu.Lock()
	if n.calls == nil {
		n.calls = map[uuid.UUID]bool{}
	}
	n.calls[ownerID] = n.calls[ownerID] || toFriends
	n.mu.Unlock()
}
func (n *stubNotifier) SetFriend(uuid.UUID, uuid.UUID, bool, int64) {}
func (n *stubNotifier) NotifyFriendship(uuid.UUID, uuid.UUID)       {}
func (n *stubNotifier) NotifyUnfriend(uuid.UUID, uuid.UUID)         {}
func (n *stubNotifier) take() map[uuid.UUID]bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := n.calls
	n.calls = map[uuid.UUID]bool{}
	return out
}

func newTracedSyncEnv(t *testing.T) (*pgxpool.Pool, *syncsvc.Service, *sqlRecorder, *stubNotifier, *time.Time) {
	t.Helper()
	t.Parallel()
	dbURL := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	basePool, err := db.Open(ctx, dbURL, log)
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

	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	notif := &stubNotifier{}
	svc := syncsvc.New(pool, syncsvc.Options{
		Notifier: notif,
		Now:      func() time.Time { return now },
	})
	return pool, svc, rec, notif, &now
}

func seedUser(t *testing.T, pool *pgxpool.Pool, username string) uuid.UUID {
	t.Helper()
	id := uuid.Must(uuid.NewV7())
	_, err := pool.Exec(context.Background(),
		`INSERT INTO users (id, username, password_hash) VALUES ($1, $2, 'hash')`,
		id, username)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func makeRawOp(t *testing.T, opID uuid.UUID, entity string, id uuid.UUID, kind string, fields map[string]any) syncsvc.RawOp {
	t.Helper()
	eb, err := json.Marshal(entity)
	if err != nil {
		t.Fatal(err)
	}
	ib, err := json.Marshal(id)
	if err != nil {
		t.Fatal(err)
	}
	kb, err := json.Marshal(kind)
	if err != nil {
		t.Fatal(err)
	}
	raw := syncsvc.RawOp{OpID: opID, Entity: eb, ID: ib, Kind: kb}
	if fields != nil {
		fb, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		raw.Fields = fb
		raw.HasFld = true
	}
	return raw
}

func TestPushStampStatementCountsAndSafeguards(t *testing.T) {
	pool, svc, rec, notif, now := newTracedSyncEnv(t)
	ctx := context.Background()

	alice := seedUser(t, pool, "alice")
	bob := seedUser(t, pool, "bob")
	devA := uuid.Must(uuid.NewV7())
	devB := uuid.Must(uuid.NewV7())

	inv, err := svc.CreateInvite(ctx, alice, "https://example.test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AcceptInvite(ctx, bob, inv.Token); err != nil {
		t.Fatal(err)
	}

	wid := uuid.Must(uuid.NewV7())
	eid := uuid.Must(uuid.NewV7())
	sid1 := uuid.Must(uuid.NewV7())
	sid2 := uuid.Must(uuid.NewV7())
	exID := uuid.Must(uuid.NewV7())

	// 1. New workout + entry + 2 sets in one push:
	//    1 INSERT workouts, 1 UPDATE workouts (friend_rev only), 1 bulk INSERT applied_ops.
	rec.reset()
	notif.take()
	resp, err := svc.Push(ctx, alice, devA, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", wid, "upsert", map[string]any{
			"title": "Push day", "startedAt": now.Format(time.RFC3339Nano),
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "exerciseEntry", eid, "upsert", map[string]any{
			"workoutId": wid, "exerciseId": exID, "position": 0,
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "set", sid1, "upsert", map[string]any{
			"workoutId": wid, "entryId": eid, "position": 0, "completedAt": now.Format(time.RFC3339Nano),
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "set", sid2, "upsert", map[string]any{
			"workoutId": wid, "entryId": eid, "position": 1, "completedAt": now.Format(time.RFC3339Nano),
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range resp.Results {
		if r.Status != "applied" {
			t.Fatalf("new workout batch op %s: %+v", r.OpID, r)
		}
	}
	if got := rec.countPrefix("UPDATE workouts "); got != 1 {
		t.Fatalf("new workout+sets ran %d UPDATE workouts, want 1", got)
	}
	if got := rec.countPrefix("INSERT INTO applied_ops"); got != 1 {
		t.Fatalf("new workout+sets ran %d INSERT INTO applied_ops, want 1", got)
	}
	if !notif.take()[alice] {
		t.Fatal("expected NotifyPush(alice, toFriends=true)")
	}

	// 2. Set push on existing visible workout: 1 UPDATE workouts (rev, updated_at, friend_rev).
	*now = now.Add(time.Minute)
	sid3 := uuid.Must(uuid.NewV7())
	rec.reset()
	notif.take()
	resp, err = svc.Push(ctx, alice, devA, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "set", sid3, "upsert", map[string]any{
			"workoutId": wid, "entryId": eid, "position": 2, "completedAt": now.Format(time.RFC3339Nano),
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("set push: %+v", resp.Results[0])
	}
	if got := rec.countPrefix("UPDATE workouts "); got != 1 {
		t.Fatalf("set push ran %d UPDATE workouts, want 1", got)
	}
	var wRev int64
	var wFriendRev *int64
	var wUpdatedAt time.Time
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if wRev != resp.Rev || wFriendRev == nil || !wUpdatedAt.Equal(*now) {
		t.Fatalf("after set push: rev=%d friend_rev=%v updated_at=%v, want rev=%d non-nil friend_rev updated_at=%v", wRev, wFriendRev, wUpdatedAt, resp.Rev, *now)
	}

	// 3. Social-only op on own visible workout leaves updated_at untouched and runs 1 UPDATE workouts.
	updatedBeforeSocial := wUpdatedAt
	*now = now.Add(5 * time.Minute)
	rec.reset()
	notif.take()
	ownCommentID := uuid.Must(uuid.NewV7())
	resp, err = svc.Push(ctx, alice, devA, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "comment", ownCommentID, "upsert", map[string]any{
			"workoutId": wid, "text": "felt good",
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("own comment: %+v", resp.Results[0])
	}
	if got := rec.countPrefix("UPDATE workouts "); got != 1 {
		t.Fatalf("own comment ran %d UPDATE workouts, want 1", got)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if !wUpdatedAt.Equal(updatedBeforeSocial) {
		t.Fatalf("own comment changed updated_at from %v to %v", updatedBeforeSocial, wUpdatedAt)
	}
	if !notif.take()[alice] {
		t.Fatal("expected NotifyPush(alice, toFriends=true) on own visible workout comment")
	}

	// 4. Social-only op on friend's visible workout leaves updated_at untouched and runs 1 UPDATE workouts.
	*now = now.Add(5 * time.Minute)
	rxID := syncsvc.WorkoutReactionID(bob, wid)
	rec.reset()
	notif.take()
	resp, err = svc.Push(ctx, bob, devB, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "reaction", rxID, "upsert", map[string]any{
			"workoutId": wid, "emoji": "🔥", "removed": false,
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("friend reaction: %+v", resp.Results[0])
	}
	if got := rec.countPrefix("UPDATE workouts "); got != 1 {
		t.Fatalf("friend reaction ran %d UPDATE workouts, want 1", got)
	}
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRev, &wFriendRev, &wUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if !wUpdatedAt.Equal(updatedBeforeSocial) {
		t.Fatalf("friend reaction changed updated_at from %v to %v", updatedBeforeSocial, wUpdatedAt)
	}
	nudges := notif.take()
	if !nudges[alice] {
		t.Fatalf("expected NotifyPush(alice, toFriends=true) on friend reaction, got %+v", nudges)
	}

	// 5. Private friend workout un-reaction bumps friend rev only, leaves friend_rev and updated_at untouched.
	*now = now.Add(time.Minute)
	if _, err := svc.Push(ctx, alice, devA, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", wid, "upsert", map[string]any{"private": true}),
	}); err != nil {
		t.Fatal(err)
	}
	var aliceRevBefore, aliceFriendRevBefore int64
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevBefore, &aliceFriendRevBefore); err != nil {
		t.Fatal(err)
	}
	var wFriendRevBefore *int64
	var wUpdatedBeforeUnreact time.Time
	if err := pool.QueryRow(ctx, `SELECT friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wFriendRevBefore, &wUpdatedBeforeUnreact); err != nil {
		t.Fatal(err)
	}

	*now = now.Add(5 * time.Minute)
	rec.reset()
	notif.take()
	resp, err = svc.Push(ctx, bob, devB, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "reaction", rxID, "upsert", map[string]any{"removed": true}),
	})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Results[0].Status != "applied" {
		t.Fatalf("un-reaction: %+v", resp.Results[0])
	}
	if got := rec.countPrefix("UPDATE workouts "); got != 1 {
		t.Fatalf("un-reaction ran %d UPDATE workouts, want 1", got)
	}
	var aliceRevAfter, aliceFriendRevAfter int64
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceRevAfter, &aliceFriendRevAfter); err != nil {
		t.Fatal(err)
	}
	if aliceRevAfter != aliceRevBefore+1 || aliceFriendRevAfter != aliceFriendRevBefore {
		t.Fatalf("alice sync_state = (%d, %d), want (%d, %d)", aliceRevAfter, aliceFriendRevAfter, aliceRevBefore+1, aliceFriendRevBefore)
	}
	var wRevAfter int64
	var wFriendRevAfter *int64
	var wUpdatedAfter time.Time
	if err := pool.QueryRow(ctx, `SELECT rev, friend_rev, updated_at FROM workouts WHERE id = $1`, wid).Scan(&wRevAfter, &wFriendRevAfter, &wUpdatedAfter); err != nil {
		t.Fatal(err)
	}
	if wRevAfter != aliceRevAfter {
		t.Fatalf("workout rev = %d, want %d", wRevAfter, aliceRevAfter)
	}
	if *wFriendRevAfter != *wFriendRevBefore {
		t.Fatalf("workout friend_rev changed from %d to %d", *wFriendRevBefore, *wFriendRevAfter)
	}
	if !wUpdatedAfter.Equal(wUpdatedBeforeUnreact) {
		t.Fatalf("un-reaction changed updated_at from %v to %v", wUpdatedBeforeUnreact, wUpdatedAfter)
	}
	nudges = notif.take()
	toFriends, notified := nudges[alice]
	if !notified || toFriends {
		t.Fatalf("expected NotifyPush(alice, toFriends=false), got notified=%v toFriends=%v", notified, toFriends)
	}

	// 6. Create + delete in same batch leaves friend_rev NULL and does not bump friend_rev.
	*now = now.Add(time.Minute)
	ephemeralW := uuid.Must(uuid.NewV7())
	ephemeralE := uuid.Must(uuid.NewV7())
	ephemeralS := uuid.Must(uuid.NewV7())
	rec.reset()
	notif.take()
	resp, err = svc.Push(ctx, alice, devA, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", ephemeralW, "upsert", map[string]any{
			"title": "Scratch", "startedAt": now.Format(time.RFC3339Nano),
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "exerciseEntry", ephemeralE, "upsert", map[string]any{
			"workoutId": ephemeralW, "exerciseId": exID, "position": 0,
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "set", ephemeralS, "upsert", map[string]any{
			"workoutId": ephemeralW, "entryId": ephemeralE, "position": 0,
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", ephemeralW, "delete", nil),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range resp.Results {
		if r.Status != "applied" {
			t.Fatalf("create+delete op %s: %+v", r.OpID, r)
		}
	}
	var delFlag bool
	var ephFriendRev *int64
	if err := pool.QueryRow(ctx, `SELECT deleted, friend_rev FROM workouts WHERE id = $1`, ephemeralW).Scan(&delFlag, &ephFriendRev); err != nil {
		t.Fatal(err)
	}
	if !delFlag || ephFriendRev != nil {
		t.Fatalf("ephemeral workout deleted=%v friend_rev=%v, want true/<nil>", delFlag, ephFriendRev)
	}
	if err := pool.QueryRow(ctx, `SELECT friend_rev FROM sync_state WHERE user_id = $1`, alice).Scan(&aliceFriendRevAfter); err != nil {
		t.Fatal(err)
	}
	if aliceFriendRevAfter != aliceFriendRevBefore {
		t.Fatalf("create+delete bumped alice friend_rev from %d to %d", aliceFriendRevBefore, aliceFriendRevAfter)
	}
	if notif.take()[alice] {
		t.Fatal("create+delete unexpectedly notified friends")
	}
}

func TestPushBulkAppliedOpsIdempotency(t *testing.T) {
	pool, svc, rec, _, now := newTracedSyncEnv(t)
	ctx := context.Background()

	alice := seedUser(t, pool, "alice")
	dev := uuid.Must(uuid.NewV7())

	// Seed a deleted workout so we can trigger a "deleted" rejection with
	// non-NULL deleted_entity and deleted_id alongside non-deleted rejections.
	delWID := uuid.Must(uuid.NewV7())
	if _, err := svc.Push(ctx, alice, dev, []syncsvc.RawOp{
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", delWID, "upsert", map[string]any{
			"title": "To delete", "startedAt": now.Format(time.RFC3339Nano),
		}),
		makeRawOp(t, uuid.Must(uuid.NewV7()), "workout", delWID, "delete", nil),
	}); err != nil {
		t.Fatal(err)
	}

	// 1. All-rejected batch: 2 distinct rejection shapes (deleted + invalid) -> 1 INSERT INTO applied_ops, rev unchanged.
	var revBefore int64
	if err := pool.QueryRow(ctx, `SELECT rev FROM sync_state WHERE user_id = $1`, alice).Scan(&revBefore); err != nil {
		t.Fatal(err)
	}
	rejOpDeleted := uuid.Must(uuid.NewV7())
	rejOpInvalid := uuid.Must(uuid.NewV7())
	rec.reset()
	rejBatch := []syncsvc.RawOp{
		makeRawOp(t, rejOpDeleted, "workout", delWID, "upsert", map[string]any{"title": "revive"}),
		makeRawOp(t, rejOpInvalid, "workout", uuid.Must(uuid.NewV7()), "upsert", map[string]any{"title": ""}),
	}
	resp, err := svc.Push(ctx, alice, dev, rejBatch)
	if err != nil {
		t.Fatal(err)
	}
	if resp.Rev != revBefore {
		t.Fatalf("all-rejected push changed rev from %d to %d", revBefore, resp.Rev)
	}
	if got := rec.countPrefix("INSERT INTO applied_ops"); got != 1 {
		t.Fatalf("all-rejected batch ran %d INSERT INTO applied_ops, want 1", got)
	}
	if resp.Results[0].Code != "deleted" || resp.Results[0].DeletedEntity != "workout" || resp.Results[0].DeletedID == nil || *resp.Results[0].DeletedID != delWID {
		t.Fatalf("unexpected deleted rejection: %+v", resp.Results[0])
	}
	if resp.Results[1].Code != "not_found" && resp.Results[1].Code != "invalid" {
		t.Fatalf("unexpected second rejection: %+v", resp.Results[1])
	}
	firstRejResults := resp.Results

	// 2. Mixed batch: 2 applied + 1 rejected + 1 intra-batch duplicate applied + 1 intra-batch duplicate rejected.
	appOp1 := uuid.Must(uuid.NewV7())
	appOp2 := uuid.Must(uuid.NewV7())
	mixRejOp := uuid.Must(uuid.NewV7())
	bw1 := uuid.Must(uuid.NewV7())
	bw2 := uuid.Must(uuid.NewV7())
	rec.reset()
	mixedBatch := []syncsvc.RawOp{
		makeRawOp(t, appOp1, "bodyWeight", bw1, "upsert", map[string]any{"measuredAt": now.Format(time.RFC3339Nano), "weightG": 75000}),
		makeRawOp(t, appOp2, "bodyWeight", bw2, "upsert", map[string]any{"measuredAt": now.Add(time.Hour).Format(time.RFC3339Nano), "weightG": 75500}),
		makeRawOp(t, mixRejOp, "workout", delWID, "upsert", map[string]any{"title": "nope"}),
		makeRawOp(t, appOp1, "bodyWeight", bw1, "upsert", map[string]any{"measuredAt": now.Format(time.RFC3339Nano), "weightG": 75000}),
		makeRawOp(t, mixRejOp, "workout", delWID, "upsert", map[string]any{"title": "nope"}),
	}
	resp, err = svc.Push(ctx, alice, dev, mixedBatch)
	if err != nil {
		t.Fatal(err)
	}
	if got := rec.countPrefix("INSERT INTO applied_ops"); got != 2 {
		t.Fatalf("mixed batch ran %d INSERT INTO applied_ops, want 2", got)
	}
	wantStatuses := []string{"applied", "applied", "rejected", "duplicate", "rejected"}
	for i, want := range wantStatuses {
		if resp.Results[i].Status != want {
			t.Fatalf("mixed[%d] status = %s, want %s (%+v)", i, resp.Results[i].Status, want, resp.Results[i])
		}
	}

	// 3. All-duplicate retry of applied + rejected ops: 0 INSERT INTO applied_ops, only 1 batch (loadPushState).
	rec.reset()
	dupBatch := []syncsvc.RawOp{
		mixedBatch[0],
		mixedBatch[1],
		rejBatch[0],
		rejBatch[1],
	}
	resp, err = svc.Push(ctx, alice, dev, dupBatch)
	if err != nil {
		t.Fatal(err)
	}
	if got := rec.countPrefix("INSERT INTO applied_ops"); got != 0 {
		t.Fatalf("all-duplicate batch ran %d INSERT INTO applied_ops, want 0", got)
	}
	if got := rec.batchCount(); got != 1 {
		t.Fatalf("all-duplicate batch sent %d batches, want 1 (load only)", got)
	}
	if resp.Results[0].Status != "duplicate" || resp.Results[1].Status != "duplicate" {
		t.Fatalf("expected duplicate for applied ops, got %+v %+v", resp.Results[0], resp.Results[1])
	}
	if resp.Results[2].Status != "rejected" || resp.Results[2].Code != firstRejResults[0].Code ||
		resp.Results[2].DeletedEntity != firstRejResults[0].DeletedEntity ||
		resp.Results[2].DeletedID == nil || *resp.Results[2].DeletedID != delWID ||
		resp.Results[2].Message != firstRejResults[0].Message {
		t.Fatalf("replayed deleted rejection mismatch: got %+v want %+v", resp.Results[2], firstRejResults[0])
	}
	if resp.Results[3].Status != "rejected" || resp.Results[3].Code != firstRejResults[1].Code ||
		resp.Results[3].DeletedEntity != "" || resp.Results[3].DeletedID != nil ||
		resp.Results[3].Message != firstRejResults[1].Message {
		t.Fatalf("replayed non-deleted rejection mismatch: got %+v want %+v", resp.Results[3], firstRejResults[1])
	}
}
