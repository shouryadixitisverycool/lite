package sync

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

type pullQueryRecord struct {
	sql   string
	args  []any
	batch bool
}

type pullTracer struct {
	enabled  atomic.Bool
	mu       sync.Mutex
	queryRTs int
	batchRTs int
	queries  []pullQueryRecord
}

func (tr *pullTracer) reset() {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	tr.queryRTs = 0
	tr.batchRTs = 0
	tr.queries = nil
}

func (tr *pullTracer) dataRTs() int {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	return tr.queryRTs + tr.batchRTs
}

func (tr *pullTracer) recorded() []pullQueryRecord {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	return append([]pullQueryRecord(nil), tr.queries...)
}

func (tr *pullTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	if !tr.enabled.Load() {
		return ctx
	}
	u := strings.ToUpper(strings.TrimSpace(d.SQL))
	if strings.HasPrefix(u, "BEGIN") || strings.HasPrefix(u, "COMMIT") || strings.HasPrefix(u, "ROLLBACK") {
		return ctx
	}
	tr.mu.Lock()
	tr.queryRTs++
	tr.queries = append(tr.queries, pullQueryRecord{
		sql:  d.SQL,
		args: append([]any(nil), d.Args...),
	})
	tr.mu.Unlock()
	return ctx
}

func (tr *pullTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (tr *pullTracer) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	if !tr.enabled.Load() {
		return ctx
	}
	tr.mu.Lock()
	tr.batchRTs++
	tr.mu.Unlock()
	return ctx
}

func (tr *pullTracer) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	if !tr.enabled.Load() {
		return
	}
	tr.mu.Lock()
	tr.queries = append(tr.queries, pullQueryRecord{
		sql:   d.SQL,
		args:  append([]any(nil), d.Args...),
		batch: true,
	})
	tr.mu.Unlock()
}

func (tr *pullTracer) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

func newPullTestDB(t *testing.T) (*pgxpool.Pool, *Service, *pullTracer) {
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

	tr := &pullTracer{}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Tracer = tr
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, New(pool, Options{}), tr
}

func insertTestUser(t *testing.T, ctx context.Context, pool *pgxpool.Pool, id uuid.UUID, username, displayName string) {
	t.Helper()
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, 'hash', $3)`,
		id, username, now); err != nil {
		t.Fatalf("insert user %s: %v", username, err)
	}
	if displayName != "" {
		if _, err := pool.Exec(ctx,
			`UPDATE profiles SET display_name = $2, updated_at = $3 WHERE user_id = $1`,
			id, displayName, now); err != nil {
			t.Fatalf("update profile %s: %v", username, err)
		}
	}
}

func makeFriends(t *testing.T, ctx context.Context, pool *pgxpool.Pool, a, b uuid.UUID) {
	t.Helper()
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for _, pair := range [][2]uuid.UUID{{a, b}, {b, a}} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO friendships (user_id, friend_id, created_at, since_rev) VALUES ($1, $2, $3, 1)`,
			pair[0], pair[1], now); err != nil {
			t.Fatalf("insert friendship: %v", err)
		}
	}
}

func TestLoadPeopleUnit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// Empty authors must return a non-nil slice that marshals as "people":[]
	// so omitzero never drops the field for protocol 3-6 clients.
	empty, err := loadPeople(ctx, nil, []Owner{{UserID: uuid.Must(uuid.NewV7()), DisplayName: "Self"}}, map[uuid.UUID]struct{}{})
	if err != nil {
		t.Fatalf("loadPeople(empty): %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("loadPeople(empty) = %#v, want non-nil empty slice", empty)
	}
	raw, err := json.Marshal(PullResponse{People: empty})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(raw, []byte(`"people":[]`)) {
		t.Fatalf("marshaled PullResponse missing \"people\":[]: %s", raw)
	}

	// All-owner authors never touch tx (nil tx panics if queried) and come back
	// sorted by unsigned 16-byte UUID order matching Postgres ORDER BY u.id.
	idLow := uuid.MustParse("01000000-0000-7000-8000-000000000001")
	idMid := uuid.MustParse("80000000-0000-7000-8000-000000000002")
	idHigh := uuid.MustParse("ff000000-0000-7000-8000-000000000003")
	owners := []Owner{
		{UserID: idHigh, Self: true, DisplayName: "Self High"},
		{UserID: idLow, Self: false, DisplayName: "Friend Low"},
		{UserID: idMid, Self: false, DisplayName: "Friend Mid"},
	}
	authors := map[uuid.UUID]struct{}{
		idHigh: {},
		idMid:  {},
		idLow:  {},
	}
	got, err := loadPeople(ctx, nil, owners, authors)
	if err != nil {
		t.Fatalf("loadPeople(all owners): %v", err)
	}
	want := []Person{
		{UserID: idLow, DisplayName: "Friend Low"},
		{UserID: idMid, DisplayName: "Friend Mid"},
		{UserID: idHigh, DisplayName: "Self High"},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("loadPeople(all owners) = %+v, want %+v", got, want)
	}
}

func TestPullFriendCustomExercises(t *testing.T) {
	pool, svc, tr := newPullTestDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)

	caller := uuid.MustParse("01000000-0000-7000-8000-000000000010")
	friend := uuid.MustParse("01000000-0000-7000-8000-000000000020")
	other := uuid.MustParse("01000000-0000-7000-8000-000000000030")
	insertTestUser(t, ctx, pool, caller, "user_a", "User A")
	insertTestUser(t, ctx, pool, friend, "user_b", "User B")
	insertTestUser(t, ctx, pool, other, "user_c", "User C")
	makeFriends(t, ctx, pool, caller, friend)

	// Distinct custom exercises covering every inclusion and exclusion rule.
	ceNullFriendRev := uuid.MustParse("02000000-0000-7000-8000-000000000001")
	ceWithFriendRev := uuid.MustParse("02000000-0000-7000-8000-000000000002")
	cePlannedOnly := uuid.MustParse("02000000-0000-7000-8000-000000000003")
	ceDeletedSet := uuid.MustParse("02000000-0000-7000-8000-000000000004")
	ceDeletedEntry := uuid.MustParse("02000000-0000-7000-8000-000000000005")
	ceDeletedEx := uuid.MustParse("02000000-0000-7000-8000-000000000006")
	ceOtherOwner := uuid.MustParse("02000000-0000-7000-8000-000000000007")
	builtInEx := uuid.MustParse("02000000-0000-7000-8000-000000000099")

	insertCE := func(id, owner uuid.UUID, rev int64, friendRev *int64, deleted bool, name string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`INSERT INTO custom_exercises
			 (id, owner_id, rev, friend_rev, deleted, updated_at, name, kind, primary_muscles, secondary_muscles, archived, sides)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, 'weightReps', ARRAY['chest'], ARRAY['triceps'], false, 1)`,
			id, owner, rev, friendRev, deleted, now, name); err != nil {
			t.Fatalf("insert custom_exercise %s: %v", name, err)
		}
	}
	frRev := int64(2)
	// friend_rev is NULL for ceNullFriendRev to prove the folded query selects
	// ce.rev (NOT NULL) rather than nullable ce.friend_rev.
	insertCE(ceNullFriendRev, friend, 2, nil, false, "Null Friend Rev Press")
	// ceWithFriendRev has friend_rev = 2, which is <= caller's cursor below (rev 2),
	// so it only arrives via attachWorkoutChildren, not queryOwnerChunk.
	insertCE(ceWithFriendRev, friend, 2, &frRev, false, "Friend Rev Row")
	insertCE(cePlannedOnly, friend, 2, nil, false, "Planned Only Curl")
	insertCE(ceDeletedSet, friend, 2, nil, false, "Deleted Set Fly")
	insertCE(ceDeletedEntry, friend, 2, nil, false, "Deleted Entry Raise")
	insertCE(ceDeletedEx, friend, 2, nil, true, "Deleted Exercise")
	insertCE(ceOtherOwner, other, 2, nil, false, "Other Owner Exercise")

	// Workout 1 (rev/friend_rev = 3): mixed custom + built-in exercises.
	w1 := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx,
		`INSERT INTO workouts (id, owner_id, rev, friend_rev, deleted, private, updated_at, title, started_at, source)
		 VALUES ($1, $2, 3, 3, false, false, $3, 'Mixed workout', $3, 'app')`,
		w1, friend, now); err != nil {
		t.Fatal(err)
	}
	addEntrySet := func(wid, exID uuid.UUID, pos int, entryDeleted, setDeleted, completed bool) {
		t.Helper()
		eid := uuid.Must(uuid.NewV7())
		sid := uuid.Must(uuid.NewV7())
		if _, err := pool.Exec(ctx,
			`INSERT INTO exercise_entries (id, owner_id, workout_id, deleted, updated_at, exercise_id, position)
			 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			eid, friend, wid, entryDeleted, now, exID, pos); err != nil {
			t.Fatal(err)
		}
		var comp *time.Time
		if completed {
			comp = &now
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO sets (id, owner_id, workout_id, entry_id, deleted, updated_at, position, type, weight_g, reps, completed_at)
			 VALUES ($1, $2, $3, $4, $5, $6, 0, 'normal', 60000, 5, $7)`,
			sid, friend, wid, eid, setDeleted, now, comp); err != nil {
			t.Fatal(err)
		}
	}
	// Reference ceNullFriendRev twice to verify DISTINCT ON deduplication.
	addEntrySet(w1, ceNullFriendRev, 0, false, false, true)
	addEntrySet(w1, ceNullFriendRev, 1, false, false, true)
	addEntrySet(w1, ceWithFriendRev, 2, false, false, true)
	addEntrySet(w1, builtInEx, 3, false, false, true)
	addEntrySet(w1, cePlannedOnly, 4, false, false, false)
	addEntrySet(w1, ceDeletedSet, 5, false, true, true)
	addEntrySet(w1, ceDeletedEntry, 6, true, false, true)
	addEntrySet(w1, ceDeletedEx, 7, false, false, true)
	addEntrySet(w1, ceOtherOwner, 8, false, false, true)

	// Advance friend sync_state to rev 3 first so we pull only w1.
	if _, err := pool.Exec(ctx, `UPDATE sync_state SET rev = 3, friend_rev = 3 WHERE user_id = $1`, friend); err != nil {
		t.Fatal(err)
	}

	var epoch uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT epoch FROM server_meta WHERE id = 1`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	// Cursor with self at tip (1) and friend at rev 2, so pull fetches only w1 (friend_rev 3).
	began := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC).UnixMilli()
	curBeforeW1, err := encodeCursor(
		epoch,
		[]Owner{{UserID: caller, Self: true}, {UserID: friend}},
		map[uuid.UUID]int64{caller: 1, friend: 2},
		map[uuid.UUID]friendship{friend: {since: 1, began: began}},
	)
	if err != nil {
		t.Fatal(err)
	}

	// Verify both pre-social (protocols 1, 2) and social (protocols 3, 5, 6).
	for _, proto := range []int{1, 2, ProtocolSocial, ProtocolNotes, 6} {
		tr.reset()
		tr.enabled.Store(true)
		resp, err := svc.Pull(ctx, caller, proto, curBeforeW1, DefaultPullLimit)
		tr.enabled.Store(false)
		if err != nil {
			t.Fatalf("Pull(proto=%d): %v", proto, err)
		}
		if len(resp.Workouts) != 1 || resp.Workouts[0].ID != w1 {
			t.Fatalf("proto=%d: got %d workouts, want [w1]", proto, len(resp.Workouts))
		}
		// 3 data round trips: RT1 batch, queryOwnerChunk batch, attachWorkoutChildren batch.
		if gotRTs := tr.dataRTs(); gotRTs != 3 {
			t.Errorf("proto=%d: got %d data round trips, want 3", proto, gotRTs)
		}
		gotIDs := make([]uuid.UUID, len(resp.CustomExercises))
		for i, ce := range resp.CustomExercises {
			gotIDs[i] = ce.ID
		}
		wantIDs := []uuid.UUID{ceNullFriendRev, ceWithFriendRev}
		if !slices.Equal(gotIDs, wantIDs) {
			t.Fatalf("proto=%d: custom exercises = %v, want %v", proto, gotIDs, wantIDs)
		}
		if resp.CustomExercises[0].Name != "Null Friend Rev Press" {
			t.Errorf("proto=%d: unexpected exercise name %q", proto, resp.CustomExercises[0].Name)
		}
	}

	// Workout 2 (rev/friend_rev = 4): built-in exercise only.
	w2 := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx,
		`INSERT INTO workouts (id, owner_id, rev, friend_rev, deleted, private, updated_at, title, started_at, source)
		 VALUES ($1, $2, 4, 4, false, false, $3, 'Built-in only', $3, 'app')`,
		w2, friend, now); err != nil {
		t.Fatal(err)
	}
	addEntrySet(w2, builtInEx, 0, false, false, true)
	if _, err := pool.Exec(ctx, `UPDATE sync_state SET rev = 4, friend_rev = 4 WHERE user_id = $1`, friend); err != nil {
		t.Fatal(err)
	}
	curBeforeW2, err := encodeCursor(
		epoch,
		[]Owner{{UserID: caller, Self: true}, {UserID: friend}},
		map[uuid.UUID]int64{caller: 1, friend: 3},
		map[uuid.UUID]friendship{friend: {since: 1, began: began}},
	)
	if err != nil {
		t.Fatal(err)
	}
	tr.reset()
	tr.enabled.Store(true)
	respBuiltIn, err := svc.Pull(ctx, caller, ProtocolSocial, curBeforeW2, DefaultPullLimit)
	tr.enabled.Store(false)
	if err != nil {
		t.Fatalf("Pull(built-in only): %v", err)
	}
	if len(respBuiltIn.Workouts) != 1 || respBuiltIn.Workouts[0].ID != w2 {
		t.Fatalf("built-in only: got %d workouts, want [w2]", len(respBuiltIn.Workouts))
	}
	if len(respBuiltIn.CustomExercises) != 0 {
		t.Fatalf("built-in only: got %d custom exercises, want 0", len(respBuiltIn.CustomExercises))
	}
	if gotRTs := tr.dataRTs(); gotRTs != 3 {
		t.Errorf("built-in only: got %d data round trips, want 3", gotRTs)
	}

	// Self-pulls (both !social and social) must NEVER queue the friend custom-exercise CTE.
	for _, proto := range []int{1, ProtocolSocial} {
		tr.reset()
		tr.enabled.Store(true)
		respSelf, err := svc.Pull(ctx, friend, proto, "", DefaultPullLimit)
		tr.enabled.Store(false)
		if err != nil {
			t.Fatalf("self Pull(proto=%d): %v", proto, err)
		}
		if len(respSelf.Workouts) != 2 {
			t.Fatalf("self Pull(proto=%d): got %d workouts, want 2", proto, len(respSelf.Workouts))
		}
		for _, q := range tr.recorded() {
			if strings.Contains(q.sql, "entries AS MATERIALIZED") {
				t.Errorf("self Pull(proto=%d) unexpectedly queued friend custom-exercise CTE", proto)
			}
		}
	}
}

func TestPullLoadPeopleOptimization(t *testing.T) {
	pool, svc, tr := newPullTestDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 2, 11, 0, 0, 0, time.UTC)

	// Pick UUIDs where non-friend sorts between friend and caller in unsigned
	// byte order to test sorting of merged owners + DB rows.
	friend := uuid.MustParse("01000000-0000-7000-8000-000000000001")
	stranger := uuid.MustParse("80000000-0000-7000-8000-000000000002")
	caller := uuid.MustParse("ff000000-0000-7000-8000-000000000003")

	insertTestUser(t, ctx, pool, friend, "user_friend", "Friend Name")
	insertTestUser(t, ctx, pool, stranger, "user_stranger", "Stranger Name")
	insertTestUser(t, ctx, pool, caller, "user_caller", "Caller Name")
	makeFriends(t, ctx, pool, caller, friend)
	makeFriends(t, ctx, pool, friend, stranger)

	w1 := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx,
		`INSERT INTO workouts (id, owner_id, rev, friend_rev, deleted, private, updated_at, title, started_at, source)
		 VALUES ($1, $2, 2, 2, false, false, $3, 'Social workout', $3, 'app')`,
		w1, friend, now); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE sync_state SET rev = 2, friend_rev = 2 WHERE user_id = $1`, friend); err != nil {
		t.Fatal(err)
	}

	var epoch uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT epoch FROM server_meta WHERE id = 1`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	began := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC).UnixMilli()
	curBeforeW1, err := encodeCursor(
		epoch,
		[]Owner{{UserID: caller, Self: true}, {UserID: friend}},
		map[uuid.UUID]int64{caller: 1, friend: 1},
		map[uuid.UUID]friendship{friend: {since: 1, began: began}},
	)
	if err != nil {
		t.Fatal(err)
	}

	countLoadPeopleQueries := func() []pullQueryRecord {
		var matched []pullQueryRecord
		for _, q := range tr.recorded() {
			if strings.Contains(q.sql, "FROM users u LEFT JOIN profiles p") && strings.Contains(q.sql, "WHERE u.id = ANY($1)") {
				matched = append(matched, q)
			}
		}
		return matched
	}

	// Case 1: workout has zero reactions/comments -> non-nil []Person{}, 0 loadPeople queries.
	tr.reset()
	tr.enabled.Store(true)
	respEmpty, err := svc.Pull(ctx, caller, ProtocolSocial, curBeforeW1, DefaultPullLimit)
	tr.enabled.Store(false)
	if err != nil {
		t.Fatalf("Pull(no authors): %v", err)
	}
	if respEmpty.People == nil || len(respEmpty.People) != 0 {
		t.Fatalf("no authors: People = %#v, want non-nil empty slice", respEmpty.People)
	}
	rawEmpty, err := json.Marshal(respEmpty)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(rawEmpty, []byte(`"people":[]`)) {
		t.Fatalf("no authors: JSON missing \"people\":[]: %s", rawEmpty)
	}
	if qs := countLoadPeopleQueries(); len(qs) != 0 {
		t.Fatalf("no authors: expected 0 loadPeople queries, got %d", len(qs))
	}

	// Case 2: reactions and comments only from self (caller) and friend ->
	// 0 loadPeople queries, 3 data round trips, people sorted by UUID.
	if _, err := pool.Exec(ctx,
		`INSERT INTO workout_reactions (id, owner_id, target_owner_id, workout_id, emoji, removed, updated_at)
		 VALUES ($1, $2, $3, $4, '🔥', false, $5)`,
		WorkoutReactionID(caller, w1), caller, friend, w1, now); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO comments (id, owner_id, target_owner_id, workout_id, text, deleted, created_at)
		 VALUES ($1, $2, $3, $4, 'Nice lift', false, $5)`,
		uuid.Must(uuid.NewV7()), friend, friend, w1, now); err != nil {
		t.Fatal(err)
	}

	tr.reset()
	tr.enabled.Store(true)
	respFriends, err := svc.Pull(ctx, caller, ProtocolSocial, curBeforeW1, DefaultPullLimit)
	tr.enabled.Store(false)
	if err != nil {
		t.Fatalf("Pull(all-friend authors): %v", err)
	}
	wantFriends := []Person{
		{UserID: friend, DisplayName: "Friend Name"},
		{UserID: caller, DisplayName: "Caller Name"},
	}
	if !slices.Equal(respFriends.People, wantFriends) {
		t.Fatalf("all-friend authors: People = %+v, want %+v", respFriends.People, wantFriends)
	}
	if qs := countLoadPeopleQueries(); len(qs) != 0 {
		t.Fatalf("all-friend authors: expected 0 loadPeople queries, got %d", len(qs))
	}
	if gotRTs := tr.dataRTs(); gotRTs != 3 {
		t.Errorf("all-friend authors: got %d data round trips, want 3", gotRTs)
	}

	// Case 3: add a comment from stranger (friend of friend, not in caller's owners) ->
	// exactly 1 loadPeople query asking ONLY for [stranger], merged result sorted by UUID.
	if _, err := pool.Exec(ctx,
		`INSERT INTO comments (id, owner_id, target_owner_id, workout_id, text, deleted, created_at)
		 VALUES ($1, $2, $3, $4, 'Great work', false, $5)`,
		uuid.Must(uuid.NewV7()), stranger, friend, w1, now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}

	tr.reset()
	tr.enabled.Store(true)
	respMixed, err := svc.Pull(ctx, caller, ProtocolSocial, curBeforeW1, DefaultPullLimit)
	tr.enabled.Store(false)
	if err != nil {
		t.Fatalf("Pull(mixed authors): %v", err)
	}
	wantMixed := []Person{
		{UserID: friend, DisplayName: "Friend Name"},
		{UserID: stranger, DisplayName: "Stranger Name"},
		{UserID: caller, DisplayName: "Caller Name"},
	}
	if !slices.Equal(respMixed.People, wantMixed) {
		t.Fatalf("mixed authors: People = %+v, want %+v", respMixed.People, wantMixed)
	}
	qs := countLoadPeopleQueries()
	if len(qs) != 1 {
		t.Fatalf("mixed authors: expected 1 loadPeople query, got %d", len(qs))
	}
	if len(qs[0].args) != 1 {
		t.Fatalf("mixed authors: expected 1 arg to loadPeople query, got %d", len(qs[0].args))
	}
	gotMissing, ok := qs[0].args[0].([]uuid.UUID)
	if !ok {
		t.Fatalf("mixed authors: arg[0] type = %T, want []uuid.UUID", qs[0].args[0])
	}
	if !slices.Equal(gotMissing, []uuid.UUID{stranger}) {
		t.Fatalf("mixed authors: loadPeople queried %v, want [%v]", gotMissing, stranger)
	}
	if gotRTs := tr.dataRTs(); gotRTs != 4 {
		t.Errorf("mixed authors: got %d data round trips, want 4", gotRTs)
	}
}
