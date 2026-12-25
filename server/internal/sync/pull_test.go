package sync

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

func openSyncTestDB(t *testing.T, maxConns int32) (*pgxpool.Pool, *Service) {
	t.Helper()
	t.Parallel()
	url := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)

	setupPool, err := db.Open(ctx, url, log)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, setupPool, log); err != nil {
		setupPool.Close()
		t.Fatal(err)
	}
	setupPool.Close()

	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	if maxConns > 0 {
		cfg.MaxConns = maxConns
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, New(pool, Options{})
}

func insertTestUser(t *testing.T, ctx context.Context, pool *pgxpool.Pool, username string) uuid.UUID {
	t.Helper()
	id := uuid.Must(uuid.NewV7())
	now := time.Now().UTC().Truncate(time.Millisecond)
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, 'unused', $3)`,
		id, username, now); err != nil {
		t.Fatalf("insert user %s: %v", username, err)
	}
	return id
}

func insertTestFriendship(t *testing.T, ctx context.Context, pool *pgxpool.Pool, a, b uuid.UUID) {
	t.Helper()
	now := time.Now().UTC().Truncate(time.Millisecond)
	if _, err := pool.Exec(ctx,
		`INSERT INTO friendships (user_id, friend_id, created_at, since_rev)
		 VALUES ($1, $2, $3, 1), ($2, $1, $3, 1)`,
		a, b, now); err != nil {
		t.Fatalf("insert friendship: %v", err)
	}
}

func TestPullMissingSyncStateRowAndSelfFriendshipGuard(t *testing.T) {
	pool, svc := openSyncTestDB(t, 0)
	ctx := context.Background()

	selfID := insertTestUser(t, ctx, pool, "self_user")
	friendID := insertTestUser(t, ctx, pool, "friend_user")
	insertTestFriendship(t, ctx, pool, selfID, friendID)

	// Remove friend's sync_state row: friend must still appear with tip 0.
	if _, err := pool.Exec(ctx, `DELETE FROM sync_state WHERE user_id = $1`, friendID); err != nil {
		t.Fatal(err)
	}
	resp, err := svc.Pull(ctx, selfID, ProtocolNotes, "", DefaultPullLimit)
	if err != nil {
		t.Fatalf("pull with missing friend sync_state: %v", err)
	}
	if len(resp.Owners) != 2 || resp.Owners[0].UserID != selfID || resp.Owners[1].UserID != friendID {
		t.Fatalf("unexpected owners: %+v", resp.Owners)
	}
	cur, ok := decodeCursor(resp.Cursor)
	if !ok {
		t.Fatalf("invalid cursor %q", resp.Cursor)
	}
	if cur.owners[selfID] != 1 {
		t.Fatalf("self cursor rev = %d, want 1", cur.owners[selfID])
	}
	if cur.owners[friendID] != 0 {
		t.Fatalf("friend cursor rev = %d, want 0", cur.owners[friendID])
	}

	// Remove self's sync_state row too: both owners have tip 0 and Pull hits fast path.
	if _, err := pool.Exec(ctx, `DELETE FROM sync_state WHERE user_id = $1`, selfID); err != nil {
		t.Fatal(err)
	}
	resp, err = svc.Pull(ctx, selfID, ProtocolNotes, "", DefaultPullLimit)
	if err != nil {
		t.Fatalf("pull with missing self and friend sync_state: %v", err)
	}
	if len(resp.Owners) != 2 || resp.HasMore || resp.Reset {
		t.Fatalf("unexpected response: owners=%d hasMore=%v reset=%v", len(resp.Owners), resp.HasMore, resp.Reset)
	}
	cur, ok = decodeCursor(resp.Cursor)
	if !ok {
		t.Fatalf("invalid cursor %q", resp.Cursor)
	}
	if len(cur.owners) != 0 {
		t.Fatalf("expected empty cursor owners when all tips are 0, got %+v", cur.owners)
	}

	// Restore self sync_state with rev=5, friend_rev=2 and insert a rogue self-friendship row.
	// Query 2 must filter out f.friend_id <> $1 so self appears once and keeps tip rev=5.
	if _, err := pool.Exec(ctx,
		`INSERT INTO sync_state (user_id, rev, friend_rev) VALUES ($1, 5, 2)`, selfID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO friendships (user_id, friend_id, created_at, since_rev) VALUES ($1, $1, now(), 1)`, selfID); err != nil {
		t.Fatal(err)
	}
	resp, err = svc.Pull(ctx, selfID, ProtocolNotes, "", DefaultPullLimit)
	if err != nil {
		t.Fatalf("pull with rogue self-friendship: %v", err)
	}
	if len(resp.Owners) != 2 {
		t.Fatalf("expected 2 owners (no duplicate self), got %d: %+v", len(resp.Owners), resp.Owners)
	}
	cur, ok = decodeCursor(resp.Cursor)
	if !ok {
		t.Fatalf("invalid cursor %q", resp.Cursor)
	}
	if cur.owners[selfID] != 5 {
		t.Fatalf("self tip overwritten by self-friendship: got rev %d, want 5", cur.owners[selfID])
	}
}

func TestPullErrorRollsBackCleanly(t *testing.T) {
	// MaxConns=1 ensures any leaked transaction or destroyed connection shows up immediately.
	pool, svc := openSyncTestDB(t, 1)
	ctx := context.Background()

	userID := insertTestUser(t, ctx, pool, "rollback_user")

	// Warm the single connection and record its baseline NewConnsCount.
	if _, err := svc.Pull(ctx, userID, ProtocolSocial, "", DefaultPullLimit); err != nil {
		t.Fatalf("initial pull: %v", err)
	}
	connsBefore := pool.Stat().NewConnsCount()

	assertHealthySingleConn := func(label string) {
		t.Helper()
		if got := pool.Stat().NewConnsCount(); got != connsBefore {
			t.Fatalf("%s: pool recreated connection (newConns=%d, want %d)", label, got, connsBefore)
		}
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatalf("%s: acquire conn: %v", label, err)
		}
		defer conn.Release()
		if conn.Conn().PgConn().IsBusy() {
			t.Fatalf("%s: connection returned busy", label)
		}
		if status := conn.Conn().PgConn().TxStatus(); status != 'I' {
			t.Fatalf("%s: connection TxStatus = %q, want 'I' (idle)", label, status)
		}
	}

	// Case 1: Error inside RT 1 after BEGIN (missing user causes ErrNoRows while Q2 is still unread).
	_, err := svc.Pull(ctx, uuid.Must(uuid.NewV7()), ProtocolSocial, "", DefaultPullLimit)
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("missing user pull err = %v, want pgx.ErrNoRows", err)
	}
	assertHealthySingleConn("RT 1 error")

	// Case 2: Error mid-transaction inside RT 2 batch while remaining queries are unread.
	// routines.exercises expects a JSON array; storing '{}' forces a scan error in scanChunkRoutines.
	badRoutineID := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx,
		`INSERT INTO routines (id, owner_id, rev, deleted, updated_at, name, position, exercises)
		 VALUES ($1, $2, 2, false, now(), 'bad', 0, '{}'::jsonb)`,
		badRoutineID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE sync_state SET rev = 2 WHERE user_id = $1`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Pull(ctx, userID, ProtocolSocial, "", DefaultPullLimit); err == nil {
		t.Fatal("expected error from malformed routine exercises, got nil")
	}
	assertHealthySingleConn("RT 2 mid-batch error")

	// Clean up the malformed row and verify normal pull still uses the same healthy connection.
	if _, err := pool.Exec(ctx, `DELETE FROM routines WHERE id = $1`, badRoutineID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Pull(ctx, userID, ProtocolSocial, "", DefaultPullLimit); err != nil {
		t.Fatalf("recovery pull failed: %v", err)
	}
	assertHealthySingleConn("post-recovery pull")

	// Case 3: Canceled context does not hang or leave the pool unusable.
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := svc.Pull(cctx, userID, ProtocolSocial, "", DefaultPullLimit); err == nil {
		t.Fatal("expected error for canceled context")
	}
	if _, err := svc.Pull(ctx, userID, ProtocolSocial, "", DefaultPullLimit); err != nil {
		t.Fatalf("pull after canceled context failed: %v", err)
	}
}

func makeRawOp(t *testing.T, entity string, id uuid.UUID, kind string, fields map[string]any) RawOp {
	t.Helper()
	ent, err := json.Marshal(entity)
	if err != nil {
		t.Fatal(err)
	}
	idJSON, err := json.Marshal(id.String())
	if err != nil {
		t.Fatal(err)
	}
	k, err := json.Marshal(kind)
	if err != nil {
		t.Fatal(err)
	}
	op := RawOp{
		OpID:   uuid.Must(uuid.NewV7()),
		Entity: ent,
		ID:     idJSON,
		Kind:   k,
	}
	if fields != nil {
		f, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		op.Fields = f
		op.HasFld = true
	}
	return op
}

func TestPullFastPathAndSlowPath(t *testing.T) {
	pool, svc := openSyncTestDB(t, 0)
	ctx := context.Background()

	selfID := insertTestUser(t, ctx, pool, "alice")
	friendID := insertTestUser(t, ctx, pool, "bob")
	insertTestFriendship(t, ctx, pool, selfID, friendID)
	selfDev := uuid.Must(uuid.NewV7())
	friendDev := uuid.Must(uuid.NewV7())

	nowStr := time.Now().UTC().Truncate(time.Millisecond).Format(tsFormat)
	bwID := uuid.Must(uuid.NewV7())
	pushSelf, err := svc.Push(ctx, selfID, selfDev, []RawOp{
		makeRawOp(t, EntityBodyWeight, bwID, KindUpsert, map[string]any{
			"measuredAt": nowStr,
			"weightG":    75000,
		}),
	})
	if err != nil || len(pushSelf.Results) != 1 || pushSelf.Results[0].Status != "applied" {
		t.Fatalf("push self: err=%v resp=%+v", err, pushSelf)
	}

	wID := uuid.Must(uuid.NewV7())
	eID := uuid.Must(uuid.NewV7())
	sID := uuid.Must(uuid.NewV7())
	exID := uuid.Must(uuid.NewV7())
	pushFriend, err := svc.Push(ctx, friendID, friendDev, []RawOp{
		makeRawOp(t, EntityWorkout, wID, KindUpsert, map[string]any{
			"title": "Leg day", "notes": nil, "startedAt": nowStr, "finishedAt": nil, "routineId": nil, "source": "app",
		}),
		makeRawOp(t, EntityExerciseEntry, eID, KindUpsert, map[string]any{
			"workoutId": wID, "exerciseId": exID, "position": 0,
			"supersetGroup": nil, "restSeconds": nil, "sides": nil, "notes": nil,
		}),
		makeRawOp(t, EntitySet, sID, KindUpsert, map[string]any{
			"workoutId": wID, "entryId": eID, "position": 0, "type": "normal",
			"weightG": 100000, "reps": 5, "durationS": nil, "distanceM": nil, "rpe": nil,
			"completedAt": nowStr, "prKinds": []string{},
		}),
	})
	if err != nil {
		t.Fatalf("push friend: %v", err)
	}
	for _, r := range pushFriend.Results {
		if r.Status != "applied" {
			t.Fatalf("friend push op not applied: %+v", r)
		}
	}

	// Verify slow path -> fast path across protocols 1, 3, 5, and 6.
	for _, proto := range []int{1, ProtocolSocial, ProtocolNotes, 6} {
		first, err := svc.Pull(ctx, selfID, proto, "", DefaultPullLimit)
		if err != nil {
			t.Fatalf("proto %d initial pull: %v", proto, err)
		}
		if first.HasMore || first.Reset {
			t.Fatalf("proto %d initial pull: hasMore=%v reset=%v", proto, first.HasMore, first.Reset)
		}
		if len(first.Owners) != 2 || !first.Owners[0].Self || first.Owners[0].UserID != selfID || first.Owners[1].UserID != friendID {
			t.Fatalf("proto %d unexpected owners: %+v", proto, first.Owners)
		}
		if len(first.BodyWeights) != 1 || first.BodyWeights[0].ID != bwID {
			t.Fatalf("proto %d expected 1 body weight, got %+v", proto, first.BodyWeights)
		}
		if len(first.Workouts) != 1 || first.Workouts[0].ID != wID || len(first.Workouts[0].Entries) != 1 || len(first.Workouts[0].Entries[0].Sets) != 1 {
			t.Fatalf("proto %d expected 1 friend workout with 1 entry and 1 set, got %+v", proto, first.Workouts)
		}
		if proto >= ProtocolSocial && first.People == nil {
			t.Fatalf("proto %d: People slice must be non-nil", proto)
		}
		if proto >= ProtocolNotes && first.ExerciseNotes == nil {
			t.Fatalf("proto %d: ExerciseNotes slice must be non-nil", proto)
		}

		// Fast path at tip.
		fast, err := svc.Pull(ctx, selfID, proto, first.Cursor, DefaultPullLimit)
		if err != nil {
			t.Fatalf("proto %d fast pull: %v", proto, err)
		}
		if fast.HasMore || fast.Reset {
			t.Fatalf("proto %d fast pull: hasMore=%v reset=%v", proto, fast.HasMore, fast.Reset)
		}
		if len(fast.Workouts) != 0 || len(fast.BodyWeights) != 0 || len(fast.CustomExercises) != 0 || len(fast.Deleted) != 0 {
			t.Fatalf("proto %d fast pull returned unexpected rows: %+v", proto, fast)
		}
		if len(fast.Owners) != 2 {
			t.Fatalf("proto %d fast pull owners=%d, want 2", proto, len(fast.Owners))
		}
		if fast.Cursor != first.Cursor {
			t.Fatalf("proto %d fast pull cursor changed: got %q, want %q", proto, fast.Cursor, first.Cursor)
		}
		if proto >= ProtocolSocial && fast.People == nil {
			t.Fatalf("proto %d fast path: People slice must be non-nil", proto)
		}
		if proto >= ProtocolNotes && fast.ExerciseNotes == nil {
			t.Fatalf("proto %d fast path: ExerciseNotes slice must be non-nil", proto)
		}
	}

	// Incremental slow path: friend logs one more set, self pulls from previous cursor.
	baseResp, err := svc.Pull(ctx, selfID, ProtocolNotes, "", DefaultPullLimit)
	if err != nil {
		t.Fatal(err)
	}
	sID2 := uuid.Must(uuid.NewV7())
	pushSet2, err := svc.Push(ctx, friendID, friendDev, []RawOp{
		makeRawOp(t, EntitySet, sID2, KindUpsert, map[string]any{
			"workoutId": wID, "entryId": eID, "position": 1, "type": "normal",
			"weightG": 105000, "reps": 5, "durationS": nil, "distanceM": nil, "rpe": nil,
			"completedAt": nowStr, "prKinds": []string{},
		}),
	})
	if err != nil || pushSet2.Results[0].Status != "applied" {
		t.Fatalf("push set 2: err=%v resp=%+v", err, pushSet2)
	}

	inc, err := svc.Pull(ctx, selfID, ProtocolNotes, baseResp.Cursor, DefaultPullLimit)
	if err != nil {
		t.Fatalf("incremental pull: %v", err)
	}
	if inc.HasMore || inc.Reset || len(inc.BodyWeights) != 0 || len(inc.Workouts) != 1 || len(inc.Workouts[0].Entries[0].Sets) != 2 {
		t.Fatalf("unexpected incremental pull result: workouts=%d bodyWeights=%d hasMore=%v reset=%v",
			len(inc.Workouts), len(inc.BodyWeights), inc.HasMore, inc.Reset)
	}

	// Pulling again with inc.Cursor hits fast path cleanly.
	afterInc, err := svc.Pull(ctx, selfID, ProtocolNotes, inc.Cursor, DefaultPullLimit)
	if err != nil {
		t.Fatalf("post-incremental fast pull: %v", err)
	}
	if afterInc.HasMore || afterInc.Reset || len(afterInc.Workouts) != 0 || afterInc.Cursor != inc.Cursor {
		t.Fatalf("expected clean fast path after incremental pull: %+v", afterInc)
	}
}
