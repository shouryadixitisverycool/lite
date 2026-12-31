package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

func (e *syncEnv) dialLive(tok string) *websocket.Conn {
	e.t.Helper()
	hdr := http.Header{}
	hdr.Set(ProtocolHeader, "1")
	hdr.Set("Authorization", "Bearer "+tok)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/v1/live",
		&websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		e.t.Fatalf("dial live: %v", err)
	}
	e.t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

// readLive returns the next message, or nil if none arrives within wait.
func readLive(t *testing.T, c *websocket.Conn, wait time.Duration) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	_, data, err := c.Read(ctx)
	if err != nil {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

// serverInvite has tok's user create a server invite code.
func (e *syncEnv) serverInvite(tok string) string {
	e.t.Helper()
	r := e.call("POST", "/v1/server-invites", tok, nil)
	wantStatus(e.t, r, http.StatusCreated, "")
	return r.str("code")
}

// friendsOf pulls as tok and returns friend user ID -> friendsSince.
func (e *syncEnv) friendsOf(tok string) map[string]string {
	e.t.Helper()
	r := e.pull(tok, "", 0)
	wantStatus(e.t, r, http.StatusOK, "")
	out := map[string]string{}
	for _, raw := range r.body["owners"].([]any) {
		o := raw.(map[string]any)
		if o["self"] == true {
			continue
		}
		since, _ := o["friendsSince"].(string)
		out[o["userId"].(string)] = since
	}
	return out
}

func (e *syncEnv) rev(userID uuid.UUID) int64 {
	e.t.Helper()
	var rev int64
	if err := e.pool.QueryRow(context.Background(),
		`SELECT rev FROM sync_state WHERE user_id = $1`, userID).Scan(&rev); err != nil {
		e.t.Fatal(err)
	}
	return rev
}

func (e *syncEnv) friendshipRows() int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM friendships`).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestRegisterWithUserInviteBefriendsCreator(t *testing.T) {
	e := newSyncEnv(t)

	// An admin CLI code has no creator, so no friendship.
	samID, _, samTok := e.registerUser("sam")
	if f := e.friendsOf(samTok); len(f) != 0 {
		t.Fatalf("sam has friends after admin invite: %v", f)
	}
	if n := e.friendshipRows(); n != 0 {
		t.Fatalf("friendships = %d, want 0", n)
	}

	// Sam logs a workout before Ria exists, so Ria's first pull has history.
	workoutID := newUUID()
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": workoutID, "kind": "upsert",
			"fields": map[string]any{"title": "Before Ria", "startedAt": "2026-12-15T09:00:00.000Z"}},
	}), http.StatusOK, "")

	samC := e.dialLive(samTok)
	if m := readLive(t, samC, 3*time.Second); m == nil || m["t"] != "hello" {
		t.Fatalf("sam hello = %v", m)
	}

	code := e.serverInvite(samTok)

	// A failed registration rolls back: no friendship, code still usable.
	wantStatus(t, e.register(code, "SAM", "correct horse battery"), http.StatusConflict, "username_taken")
	if n := e.friendshipRows(); n != 0 {
		t.Fatalf("friendships after failed register = %d, want 0", n)
	}

	samRevBefore := e.rev(samID)
	ria := e.register(code, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")
	riaTok := token(ria)
	riaID := uuid.MustParse(ria.body["user"].(map[string]any)["id"].(string))

	// The live hub nudges Sam, the same as a friend invite accept.
	if m := readLive(t, samC, 3*time.Second); m == nil || m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("sam nudge after ria registered = %v", m)
	}

	// Sam's phone hears of it too, once.
	if got, want := e.sink.joined(), [][2]uuid.UUID{{riaID, samID}}; !slices.Equal(got, want) {
		t.Fatalf("joined = %v, want %v", got, want)
	}

	// Both users see the other in owners, with friendsSince set.
	if f := e.friendsOf(samTok); f[riaID.String()] == "" || len(f) != 1 {
		t.Fatalf("sam's friends = %v, want ria", f)
	}
	if f := e.friendsOf(riaTok); f[samID.String()] == "" || len(f) != 1 {
		t.Fatalf("ria's friends = %v, want sam", f)
	}
	// Each user's rev went up once, like an accept.
	if got := e.rev(samID); got != samRevBefore+1 {
		t.Fatalf("sam rev = %d, want %d", got, samRevBefore+1)
	}
	if got := e.rev(riaID); got != 2 {
		t.Fatalf("ria rev = %d, want 2", got)
	}

	// Ria's first pull includes Sam's earlier workout.
	rp := e.pull(riaTok, "", 0)
	wantStatus(t, rp, http.StatusOK, "")
	found := false
	for _, raw := range rp.body["workouts"].([]any) {
		if raw.(map[string]any)["id"] == workoutID {
			found = true
		}
	}
	if !found {
		t.Fatalf("ria's pull is missing sam's workout: %s", rp.raw)
	}

	// A friend invite between them now says they're already friends.
	inv := e.call("POST", "/v1/invites", samTok, nil)
	wantStatus(t, inv, http.StatusCreated, "")
	wantStatus(t, e.call("POST", "/v1/invites/"+inv.str("token")+"/accept", riaTok, nil), http.StatusConflict, "already_friends")

	// Ria's pushes reach Sam, so the hub's friend cache has the pair.
	wantStatus(t, e.push(riaTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": "Ria Live", "startedAt": "2026-12-15T10:00:00.000Z"}},
	}), http.StatusOK, "")
	if m := readLive(t, samC, 3*time.Second); m == nil || m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("sam nudge after ria pushed = %v", m)
	}

	// Unfriending clears the cache entry the register added: Ria's next push
	// doesn't reach Sam.
	wantStatus(t, e.call("DELETE", "/v1/friends/"+samID.String(), riaTok, nil), http.StatusNoContent, "")
	if m := readLive(t, samC, 3*time.Second); m == nil || m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("sam nudge after unfriend = %v", m)
	}
	time.Sleep(150 * time.Millisecond) // past the coalesce window
	wantStatus(t, e.push(riaTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": "After Unfriend", "startedAt": "2026-12-15T11:00:00.000Z"}},
	}), http.StatusOK, "")
	if m := readLive(t, samC, 300*time.Millisecond); m != nil {
		t.Fatalf("sam got a nudge after unfriend: %v", m)
	}
}

func TestRegisterSkipsFriendshipWhenCreatorGone(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	code := e.serverInvite(samTok)
	// Deleting a user sets created_by to NULL, which looks like an admin code.
	if _, err := e.pool.Exec(context.Background(),
		`UPDATE server_invites SET created_by = NULL WHERE created_by = $1`, samID); err != nil {
		t.Fatal(err)
	}
	ria := e.register(code, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")
	if n := e.friendshipRows(); n != 0 {
		t.Fatalf("friendships = %d, want 0", n)
	}
}

func TestRegisterSkipsFriendshipAtFriendLimit(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	code := e.serverInvite(samTok)

	// Give Sam MaxFriends friends without going through the API.
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx,
		`WITH u AS (
		   INSERT INTO users (id, username, password_hash)
		   SELECT gen_random_uuid(), 'filler_' || i, 'x' FROM generate_series(1, $2) AS i
		   RETURNING id
		 )
		 INSERT INTO friendships (user_id, friend_id, created_at)
		 SELECT $1::uuid, id, now() FROM u UNION ALL SELECT id, $1::uuid, now() FROM u`,
		samID, syncsvc.MaxFriends); err != nil {
		t.Fatal(err)
	}
	samRev := e.rev(samID)

	ria := e.register(code, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")
	riaID := uuid.MustParse(ria.body["user"].(map[string]any)["id"].(string))
	if f := e.friendsOf(token(ria)); len(f) != 0 {
		t.Fatalf("ria's friends = %v, want none", f)
	}
	if got := e.rev(samID); got != samRev {
		t.Fatalf("sam rev = %d, want unchanged %d", got, samRev)
	}
	if got := e.rev(riaID); got != 1 {
		t.Fatalf("ria rev = %d, want 1", got)
	}
}

// Many people registering with one creator's codes at once, while that
// creator accepts friend invites, must neither deadlock nor lose a
// friendship.
func TestRegisterFriendshipConcurrency(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	const n = 6
	codes := make([]string, n)
	for i := range codes {
		codes[i] = e.serverInvite(samTok)
	}
	_, _, kaiTok := e.registerUser("kai")
	inv := e.call("POST", "/v1/invites", kaiTok, nil)
	wantStatus(t, inv, http.StatusCreated, "")

	var wg sync.WaitGroup
	start := make(chan struct{})
	statuses := make([]int, n)
	for i := range n {
		wg.Go(func() {
			<-start
			statuses[i] = e.register(codes[i], "user"+string(rune('a'+i)), "correct horse battery").code
		})
	}
	var acceptStatus int
	wg.Go(func() {
		<-start
		acceptStatus = e.call("POST", "/v1/invites/"+inv.str("token")+"/accept", samTok, nil).code
	})
	close(start)
	wg.Wait()
	for i, c := range statuses {
		if c != http.StatusCreated {
			t.Fatalf("register %d = %d", i, c)
		}
	}
	if acceptStatus != http.StatusOK {
		t.Fatalf("accept = %d", acceptStatus)
	}
	if f := e.friendsOf(samTok); len(f) != n+1 {
		t.Fatalf("sam has %d friends, want %d", len(f), n+1)
	}
	// One bump per register plus one for the accept, on top of sign-up's 1.
	if got := e.rev(samID); got != 1+n+1 {
		t.Fatalf("sam rev = %d, want %d", got, 1+n+1)
	}
}

// CreateInvite locks the creator's users row. Register's friendship insert
// needs KEY SHARE on that row for its foreign keys, so the lock must not be
// FOR UPDATE, or Register, CreateInvite and RevokeDevice can deadlock. This
// parks a real CreateInvite while it holds that lock (its invite insert waits
// on the device row, the way it would behind a RevokeDevice) and checks that
// a registration with the same creator's code still goes through.
func TestRegisterNotBlockedByCreateInvite(t *testing.T) {
	e := newSyncEnv(t)
	_, samDevice, samTok := e.registerUser("sam")
	code := e.serverInvite(samTok)

	ctx := context.Background()
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT 1 FROM devices WHERE id = $1 FOR UPDATE`, samDevice); err != nil {
		t.Fatal(err)
	}

	created := make(chan resp, 1)
	go func() { created <- e.call("POST", "/v1/server-invites", samTok, nil) }()
	// Wait until CreateInvite holds the users lock and is stuck on the device.
	deadline := time.Now().Add(5 * time.Second)
	for {
		var n int
		if err := e.pool.QueryRow(ctx,
			`SELECT count(*) FROM pg_stat_activity
			 WHERE datname = current_database() AND wait_event_type = 'Lock'
			   AND query LIKE 'INSERT INTO server_invites%'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("CreateInvite never blocked on the device row")
		}
		time.Sleep(10 * time.Millisecond)
	}

	done := make(chan resp, 1)
	go func() { done <- e.register(code, "ria", "correct horse battery") }()
	select {
	case r := <-done:
		wantStatus(t, r, http.StatusCreated, "")
	case <-time.After(5 * time.Second):
		t.Fatal("register blocked behind CreateInvite's users lock")
	}
	if n := e.friendshipRows(); n != 2 {
		t.Fatalf("friendships = %d, want 2", n)
	}

	_ = tx.Rollback(ctx)
	wantStatus(t, <-created, http.StatusCreated, "")
}

// A failure after the friendship writes rolls them back with the rest of the
// registration, and the code stays usable.
func TestRegisterRollsBackFriendship(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	code := e.serverInvite(samTok)
	samRev := e.rev(samID)

	// Make the device insert, Register's last statement, fail for one name.
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `
		CREATE FUNCTION fail_device() RETURNS trigger AS $$
		BEGIN
		  IF NEW.name = 'Broken Phone' THEN RAISE EXCEPTION 'injected failure'; END IF;
		  RETURN NEW;
		END $$ LANGUAGE plpgsql;
		CREATE TRIGGER fail_device BEFORE INSERT ON devices FOR EACH ROW EXECUTE FUNCTION fail_device();`); err != nil {
		t.Fatal(err)
	}
	r := e.call("POST", "/v1/register", "", map[string]any{
		"inviteCode": code, "username": "ria", "password": "correct horse battery",
		"device": map[string]string{"name": "Broken Phone", "platform": "android"},
	})
	wantStatus(t, r, http.StatusInternalServerError, "internal")
	if n := e.friendshipRows(); n != 0 {
		t.Fatalf("friendships after failed register = %d, want 0", n)
	}
	if got := e.rev(samID); got != samRev {
		t.Fatalf("sam rev = %d, want unchanged %d", got, samRev)
	}

	ria := e.register(code, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")
	if n := e.friendshipRows(); n != 2 {
		t.Fatalf("friendships = %d, want 2", n)
	}
}
