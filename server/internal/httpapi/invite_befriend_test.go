package httpapi

import (
	"context"
	"crypto/sha256"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
)

func (e *syncEnv) inviteWith(tok string, body any, wantAddFriend bool) string {
	e.t.Helper()
	r := e.call("POST", "/v1/server-invites", tok, body)
	wantStatus(e.t, r, http.StatusCreated, "")
	if got, ok := r.body["addFriend"].(bool); !ok || got != wantAddFriend {
		e.t.Fatalf("addFriend in reply = %v, want %v", r.body["addFriend"], wantAddFriend)
	}
	return r.str("code")
}

func TestInviteAddFriendChoice(t *testing.T) {
	for _, tc := range []struct {
		name string
		body any
		want bool
	}{
		{"no body, like apps up to 1.6.0", nil, true},
		{"field missing", map[string]any{}, true},
		{"null", map[string]any{"addFriend": nil}, true},
		{"on", map[string]any{"addFriend": true}, true},
		{"off", map[string]any{"addFriend": false}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newSyncEnv(t)
			samID, _, samTok := e.registerUser("sam")
			code := e.inviteWith(samTok, tc.body, tc.want)
			revBefore := e.rev(samID)

			// What the new person sends has no say in it.
			ria := e.call("POST", "/v1/register", "", map[string]any{
				"inviteCode": code, "username": "ria", "password": "correct horse battery",
				"device": phone, "addFriend": !tc.want,
			})
			wantStatus(t, ria, http.StatusCreated, "")
			riaID := uuid.MustParse(ria.body["user"].(map[string]any)["id"].(string))
			sams, rias := e.friendsOf(samTok), e.friendsOf(token(ria))
			if tc.want {
				if sams[riaID.String()] == "" || rias[samID.String()] == "" {
					t.Fatalf("not friends: sam %v, ria %v", sams, rias)
				}
				return
			}
			if len(sams) != 0 || len(rias) != 0 || e.friendshipRows() != 0 {
				t.Fatalf("friends anyway: sam %v, ria %v", sams, rias)
			}
			if got := e.rev(samID); got != revBefore {
				t.Fatalf("sam rev = %d, want unchanged %d", got, revBefore)
			}
			wantStatus(t, e.register(code, "kai", "correct horse battery"), http.StatusForbidden, "invalid_invite")

			// They can still become friends later.
			inv := e.call("POST", "/v1/invites", samTok, nil)
			wantStatus(t, inv, http.StatusCreated, "")
			wantStatus(t, e.call("POST", "/v1/invites/"+inv.str("token")+"/accept", token(ria), nil), http.StatusOK, "")
		})
	}
}

// Without a friendship neither side sees the other's workouts, and signing up
// sends the inviter nothing.
func TestInviteWithoutFriendSharesNothing(t *testing.T) {
	e := newSyncEnv(t)
	_, _, samTok := e.registerUser("sam")
	log := func(tok, title string) {
		t.Helper()
		wantStatus(t, e.push(tok, []map[string]any{
			{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
				"fields": map[string]any{"title": title, "startedAt": "2026-12-15T09:00:00.000Z"}},
		}), http.StatusOK, "")
	}
	log(samTok, "Sam's workout")
	code := e.inviteWith(samTok, map[string]any{"addFriend": false}, false)
	samC := e.dialLive(samTok)
	if m := readLive(t, samC, 3*time.Second); m == nil || m["t"] != "hello" {
		t.Fatalf("sam hello = %v", m)
	}
	ria := e.register(code, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")
	log(token(ria), "Ria's workout")
	if m := readLive(t, samC, 300*time.Millisecond); m != nil {
		t.Fatalf("sam got a nudge: %v", m)
	}
	for tok, other := range map[string]string{samTok: "Ria's workout", token(ria): "Sam's workout"} {
		if r := e.pull(tok, "", 0); strings.Contains(r.raw, other) {
			t.Fatalf("pull shows %q: %s", other, r.raw)
		}
	}
}

func TestInviteRejectsBadChoice(t *testing.T) {
	e := newSyncEnv(t)
	_, _, tok := e.registerUser("sam")
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, map[string]any{"addFriend": "no"}),
		http.StatusBadRequest, "invalid_request")
	var n int
	if err := e.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM server_invites WHERE created_by IS NOT NULL`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("%d codes made, want 0", n)
	}
}

// A proxy may pass on an old app's empty request as chunked, with no length.
func TestInviteEmptyChunkedBody(t *testing.T) {
	e := newSyncEnv(t)
	_, _, tok := e.registerUser("sam")
	req := httptest.NewRequest(http.MethodPost, "/v1/server-invites", io.NopCloser(strings.NewReader("")))
	if req.ContentLength != -1 {
		t.Fatalf("ContentLength = %d, want -1", req.ContentLength)
	}
	req.Header.Set(ProtocolHeader, "1")
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated || !strings.Contains(rec.Body.String(), `"addFriend":true`) {
		t.Fatalf("got %d %s, want 201 with addFriend true", rec.Code, rec.Body)
	}
}

// Servers up to 0.5.3 look a code up by its plain hash and always befriend its
// creator. After a rollback they must not find a code made without a friend.
func TestOlderServerCannotUseNoFriendCode(t *testing.T) {
	e := newSyncEnv(t)
	_, _, tok := e.registerUser("sam")
	found := func(code string) (n int) {
		t.Helper()
		sum := sha256.Sum256([]byte(strings.ReplaceAll(code, "-", "")))
		if err := e.pool.QueryRow(context.Background(),
			`SELECT count(*) FROM server_invites WHERE code_hash = $1`, sum[:]).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := found(e.inviteWith(tok, nil, true)); n != 1 {
		t.Fatalf("an older server finds %d friend codes, want 1", n)
	}
	if n := found(e.inviteWith(tok, map[string]any{"addFriend": false}, false)); n != 0 {
		t.Fatalf("an older server finds %d no-friend codes, want 0", n)
	}
}

func TestNoFriendInvitesCountAndDieWithTheirDevice(t *testing.T) {
	e := newSyncEnv(t)
	_, device, tok := e.registerUser("sam")
	off := map[string]any{"addFriend": false}
	var code string
	for i := range accounts.MaxInvites {
		if i%2 == 0 {
			code = e.inviteWith(tok, off, false)
		} else {
			e.serverInvite(tok)
		}
	}
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, off), http.StatusConflict, "too_many_invites")
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, nil), http.StatusConflict, "too_many_invites")

	wantStatus(t, e.call("DELETE", "/v1/devices/"+device.String(), tok, nil), http.StatusNoContent, "")
	wantStatus(t, e.register(code, "ria", "correct horse battery"), http.StatusForbidden, "invalid_invite")
}
