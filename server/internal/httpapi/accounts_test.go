package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

// Unit tests that need no database.

func TestBearerToken(t *testing.T) {
	tests := []struct {
		header string
		want   string
		ok     bool
	}{
		{"Bearer abc", "abc", true},
		{"bearer abc", "abc", true},
		{"BEARER  abc ", "abc", true},
		{"", "", false},
		{"Bearer", "", false},
		{"Bearer ", "", false},
		{"Basic abc", "", false},
		{"Bearerabc", "", false},
	}
	for _, tt := range tests {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		if tt.header != "" {
			r.Header.Set("Authorization", tt.header)
		}
		got, ok := bearerToken(r)
		if got != tt.want || ok != tt.ok {
			t.Errorf("%q: got %q %v, want %q %v", tt.header, got, ok, tt.want, tt.ok)
		}
	}
}

func TestFailMapsUnauthorized(t *testing.T) {
	a := New(slog.New(slog.DiscardHandler), fakeDB{}, Options{})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/server-invites", nil)
	a.fail(rec, req, accounts.ErrUnauthorized)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"error":"unauthorized"`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if rec.Header().Get("WWW-Authenticate") == "" {
		t.Error("401 without WWW-Authenticate")
	}
}

func TestClientIP(t *testing.T) {
	tests := []struct {
		name    string
		trust   bool
		remote  string
		xff     []string
		wantIP  string
		wantKey string
	}{
		{"peer", false, "203.0.113.7:5000", nil, "203.0.113.7", "203.0.113.7"},
		{"xff ignored without trust", false, "203.0.113.7:5000", []string{"198.51.100.1"}, "203.0.113.7", "203.0.113.7"},
		{"xff ignored from an untrusted peer", true, "203.0.113.7:5000", []string{"198.51.100.1"}, "203.0.113.7", "203.0.113.7"},
		{"xff ignored from an untrusted private peer", true, "192.168.1.20:5000", []string{"198.51.100.1"}, "192.168.1.20", "192.168.1.20"},
		{"ipv4-mapped proxy", true, "[::ffff:10.0.0.2]:5000", []string{"198.51.100.4"}, "198.51.100.4", "198.51.100.4"},
		{"loopback proxy", true, "127.0.0.1:5000", []string{"198.51.100.3"}, "198.51.100.3", "198.51.100.3"},
		{"last xff entry", true, "10.0.0.2:5000", []string{"1.1.1.1, 198.51.100.1"}, "198.51.100.1", "198.51.100.1"},
		{"last of several headers", true, "10.0.0.2:5000", []string{"1.1.1.1", "198.51.100.2"}, "198.51.100.2", "198.51.100.2"},
		{"junk xff falls back to peer", true, "10.0.0.2:5000", []string{"not-an-ip"}, "10.0.0.2", "10.0.0.2"},
		{"no xff with trust", true, "10.0.0.2:5000", nil, "10.0.0.2", "10.0.0.2"},
		{"ipv6 keyed by /64", false, "[2001:db8:1:2:3:4:5:6]:5000", nil, "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var opts Options
			if tt.trust {
				opts.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32"), netip.MustParsePrefix("10.0.0.0/8")}
			}
			a := New(slog.New(slog.DiscardHandler), fakeDB{}, opts)
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.RemoteAddr = tt.remote
			for _, v := range tt.xff {
				r.Header.Add("X-Forwarded-For", v)
			}
			if got := a.clientIP(r); got != tt.wantIP {
				t.Errorf("clientIP = %q, want %q", got, tt.wantIP)
			}
			if got := a.ipKey(r); got != tt.wantKey {
				t.Errorf("ipKey = %q, want %q", got, tt.wantKey)
			}
		})
	}
}

// Integration tests against PostgreSQL. They skip when LITE_TEST_DATABASE_URL
// is unset.

type env struct {
	t    *testing.T
	pool *pgxpool.Pool
	acc  *accounts.Service
	h    http.Handler
	api  *API
	now  atomic.Int64 // unix nanoseconds of the fake rate-limit clock
	ip   atomic.Int32 // gives each request its own client IP unless set

	proto string // X-Lite-Protocol that call sends; empty means "1", the oldest supported
}

// newEnv gives the test its own database and API, so env tests run in
// parallel. It calls t.Parallel, so call it once per test, before anything
// that has to run serially.
func newEnv(t *testing.T) *env {
	t.Helper()
	t.Parallel()
	url := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	pool, err := db.Open(ctx, url, log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, log); err != nil {
		t.Fatal(err)
	}
	acc, err := accounts.New(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, pool: pool, acc: acc}
	e.now.Store(time.Unix(1_800_000_000, 0).UnixNano())
	api := New(log, pool, Options{Accounts: acc, Now: func() time.Time { return time.Unix(0, e.now.Load()) }})
	e.api = api
	e.h = api.Handler()
	return e
}

type resp struct {
	code int
	hdr  http.Header
	body map[string]any
	raw  string
}

func (r resp) str(k string) string { s, _ := r.body[k].(string); return s }

// call sends a request from a fresh client IP unless remote is set.
func (e *env) call(method, path, token string, body any, remote ...string) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set(ProtocolHeader, cmp.Or(e.proto, "1"))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if len(remote) > 0 {
		req.RemoteAddr = remote[0]
	} else {
		req.RemoteAddr = fmt.Sprintf("192.0.2.%d:1234", e.ip.Add(1)%250)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	out := resp{code: rec.Code, hdr: rec.Header(), raw: rec.Body.String()}
	_ = json.Unmarshal(rec.Body.Bytes(), &out.body)
	return out
}

func (e *env) adminInvite() string {
	e.t.Helper()
	code, _, err := e.acc.CreateInvite(context.Background(), nil)
	if err != nil {
		e.t.Fatal(err)
	}
	return code
}

var phone = map[string]string{"name": "Pixel 9", "platform": "android"}

func (e *env) register(code, username, password string) resp {
	e.t.Helper()
	return e.call("POST", "/v1/register", "", map[string]any{
		"inviteCode": code, "username": username, "password": password, "device": phone,
	})
}

func (e *env) login(username, password string, remote ...string) resp {
	e.t.Helper()
	return e.call("POST", "/v1/login", "", map[string]any{
		"username": username, "password": password, "device": phone,
	}, remote...)
}

func wantStatus(t *testing.T, r resp, code int, errCode string) {
	t.Helper()
	if r.code != code {
		t.Fatalf("status %d, want %d: %s", r.code, code, r.raw)
	}
	if errCode != "" && r.str("error") != errCode {
		t.Fatalf("error %q, want %q: %s", r.str("error"), errCode, r.raw)
	}
}

func token(r resp) string { s, _ := r.body["token"].(string); return s }

func TestAccountLifecycle(t *testing.T) {
	e := newEnv(t)

	reg := e.register(e.adminInvite(), "Sam", "correct horse battery")
	wantStatus(t, reg, http.StatusCreated, "")
	user := reg.body["user"].(map[string]any)
	if user["username"] != "sam" {
		t.Fatalf("username %v, want lowercased sam", user["username"])
	}
	tok1 := token(reg)
	if len(tok1) != 43 {
		t.Fatalf("token %q", tok1)
	}
	// Only the hash is stored.
	var stored int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM devices WHERE token_hash = $1::text::bytea`, tok1).Scan(&stored)
	if stored != 0 {
		t.Fatal("raw token found in the database")
	}

	me := e.call("GET", "/v1/me", tok1, nil)
	wantStatus(t, me, http.StatusOK, "")
	if me.body["id"] != user["id"] || me.body["deviceId"] != reg.body["deviceId"] {
		t.Fatalf("me = %v", me.body)
	}

	// Second device.
	li := e.login("SAM ", "correct horse battery")
	wantStatus(t, li, http.StatusOK, "")
	tok2 := token(li)

	devs := e.call("GET", "/v1/devices", tok2, nil)
	wantStatus(t, devs, http.StatusOK, "")
	list := devs.body["devices"].([]any)
	if len(list) != 2 {
		t.Fatalf("devices = %v", list)
	}
	first := list[0].(map[string]any)
	if first["id"] != li.body["deviceId"] || first["current"] != true || list[1].(map[string]any)["current"] != false {
		t.Fatalf("want newest first and current flagged: %v", list)
	}

	// Revoke device 1 from device 2: its token stops working at once.
	wantStatus(t, e.call("DELETE", "/v1/devices/"+reg.body["deviceId"].(string), tok2, nil), http.StatusNoContent, "")
	r := e.call("GET", "/v1/me", tok1, nil)
	wantStatus(t, r, http.StatusUnauthorized, "unauthorized")
	if r.hdr.Get("WWW-Authenticate") == "" {
		t.Error("401 without WWW-Authenticate")
	}
	// Revoking it again is a 404.
	wantStatus(t, e.call("DELETE", "/v1/devices/"+reg.body["deviceId"].(string), tok2, nil), http.StatusNotFound, "not_found")

	// Logout revokes the current device.
	wantStatus(t, e.call("POST", "/v1/logout", tok2, nil), http.StatusNoContent, "")
	wantStatus(t, e.call("GET", "/v1/me", tok2, nil), http.StatusUnauthorized, "unauthorized")
	wantStatus(t, e.call("POST", "/v1/logout", tok2, nil), http.StatusUnauthorized, "unauthorized")
}

func TestAuthRejects(t *testing.T) {
	e := newEnv(t)
	tok := token(e.register(e.adminInvite(), "sam", "correct horse battery"))
	for name, h := range map[string]string{
		"missing":      "",
		"wrong scheme": "Basic " + tok,
		"malformed":    "Bearer not-a-token",
		"unknown":      "Bearer " + strings.Repeat("A", 43),
		"truncated":    "Bearer " + tok[:42],
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
			req.Header.Set(ProtocolHeader, "1")
			if h != "" {
				req.Header.Set("Authorization", h)
			}
			rec := httptest.NewRecorder()
			e.h.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"error":"unauthorized"`) {
				t.Fatalf("%d %s", rec.Code, rec.Body)
			}
		})
	}
}

func TestLoginFailuresLookAlike(t *testing.T) {
	e := newEnv(t)
	e.register(e.adminInvite(), "sam", "correct horse battery")
	wrong := e.login("sam", "wrong password")
	unknown := e.login("nobody", "wrong password")
	wantStatus(t, wrong, http.StatusUnauthorized, "invalid_credentials")
	wantStatus(t, unknown, http.StatusUnauthorized, "invalid_credentials")
	if wrong.raw != unknown.raw {
		t.Fatalf("bodies differ:\n%s\n%s", wrong.raw, unknown.raw)
	}
	wantStatus(t, e.login("sam", strings.Repeat("x", 10_000)), http.StatusUnauthorized, "invalid_credentials")
	// Junk usernames, including ones Postgres would reject, get the same 401.
	wantStatus(t, e.login(strings.Repeat("a", 10_000), "wrong password"), http.StatusUnauthorized, "invalid_credentials")
	wantStatus(t, e.login("a\x00b", "wrong password"), http.StatusUnauthorized, "invalid_credentials")
	wantStatus(t, e.call("POST", "/v1/login", "", map[string]any{"username": "sam", "password": "correct horse battery"}),
		http.StatusBadRequest, "invalid_request") // no device
	// Rejected requests never get a per-username limiter key.
	if n := e.api.limits.loginUser.Len(); n != 2 {
		t.Fatalf("loginUser has %d keys, want 2 (sam, nobody)", n)
	}
	wantStatus(t, e.call("POST", "/v1/login", "", "not an object"), http.StatusBadRequest, "invalid_request")
}

func TestInviteCodes(t *testing.T) {
	e := newEnv(t)
	code := e.adminInvite()
	sam := e.register(code, "sam", "correct horse battery")
	wantStatus(t, sam, http.StatusCreated, "")

	// Reused.
	wantStatus(t, e.register(code, "ria", "correct horse battery"), http.StatusForbidden, "invalid_invite")
	// Made up or malformed.
	wantStatus(t, e.register("AAAAA-AAAAA-AAAAA-AAAAA", "ria", "correct horse battery"), http.StatusForbidden, "invalid_invite")
	wantStatus(t, e.register("", "ria", "correct horse battery"), http.StatusForbidden, "invalid_invite")

	// Expired.
	expired := e.adminInvite()
	if _, err := e.pool.Exec(context.Background(), `UPDATE server_invites SET expires_at = now() - interval '1 second' WHERE used_at IS NULL`); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, e.register(expired, "ria", "correct horse battery"), http.StatusForbidden, "invalid_invite")

	// A taken username is only revealed to someone holding a valid code, and
	// the failed attempt doesn't use up the code.
	samTok := token(sam)
	ci := e.call("POST", "/v1/server-invites", samTok, nil)
	wantStatus(t, ci, http.StatusCreated, "")
	userCode := ci.str("code")
	wantStatus(t, e.register(userCode, "SAM", "correct horse battery"), http.StatusConflict, "username_taken")
	// Typed sloppily: lowercase, spaces.
	sloppy := strings.ToLower(strings.ReplaceAll(userCode, "-", " "))
	ria := e.register(sloppy, "ria", "correct horse battery")
	wantStatus(t, ria, http.StatusCreated, "")

	var usedBy string
	_ = e.pool.QueryRow(context.Background(),
		`SELECT used_by::text FROM server_invites WHERE created_by IS NOT NULL`).Scan(&usedBy)
	if usedBy != ria.body["user"].(map[string]any)["id"] {
		t.Fatalf("used_by = %q", usedBy)
	}

	// Validation errors come before the invite is touched.
	wantStatus(t, e.register(e.adminInvite(), "x", "correct horse battery"), http.StatusBadRequest, "invalid_request")
	wantStatus(t, e.register(e.adminInvite(), "kai", "short"), http.StatusBadRequest, "invalid_request")
}

func TestInviteRace(t *testing.T) {
	e := newEnv(t)
	code := e.adminInvite()
	const n = 5
	var wg sync.WaitGroup
	codes := make([]int, n)
	for i := range n {
		wg.Go(func() {
			codes[i] = e.register(code, fmt.Sprintf("user%d", i), "correct horse battery").code
		})
	}
	wg.Wait()
	created := 0
	for _, c := range codes {
		switch c {
		case http.StatusCreated:
			created++
		case http.StatusForbidden:
		default:
			t.Fatalf("unexpected status %d", c)
		}
	}
	if created != 1 {
		t.Fatalf("%d accounts from one invite, want 1", created)
	}
}

func TestInviteCap(t *testing.T) {
	e := newEnv(t)
	tok := token(e.register(e.adminInvite(), "sam", "correct horse battery"))
	for range accounts.MaxInvites {
		wantStatus(t, e.call("POST", "/v1/server-invites", tok, nil), http.StatusCreated, "")
	}
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, nil), http.StatusConflict, "too_many_invites")
	// Using codes doesn't free up the cap.
	if _, err := e.pool.Exec(context.Background(), `UPDATE server_invites SET used_at = now() WHERE created_by IS NOT NULL`); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, nil), http.StatusConflict, "too_many_invites")
	// Codes made over a week ago stop counting.
	if _, err := e.pool.Exec(context.Background(), `UPDATE server_invites SET created_at = now() - interval '8 days'`); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, e.call("POST", "/v1/server-invites", tok, nil), http.StatusCreated, "")
}

func TestRevokeDeletesDevicesInvites(t *testing.T) {
	e := newEnv(t)
	reg := e.register(e.adminInvite(), "sam", "correct horse battery")
	thief := token(e.login("sam", "correct horse battery"))
	stolen := e.call("POST", "/v1/server-invites", thief, nil).str("code")
	mine := e.call("POST", "/v1/server-invites", token(reg), nil).str("code")
	if stolen == "" || mine == "" {
		t.Fatal("no invite codes")
	}
	var thiefDevice string
	_ = e.pool.QueryRow(context.Background(), `SELECT id::text FROM devices WHERE id <> $1`, reg.str("deviceId")).Scan(&thiefDevice)
	wantStatus(t, e.call("DELETE", "/v1/devices/"+thiefDevice, token(reg), nil), http.StatusNoContent, "")
	wantStatus(t, e.register(stolen, "mallory", "correct horse battery"), http.StatusForbidden, "invalid_invite")
	wantStatus(t, e.register(mine, "ria", "correct horse battery"), http.StatusCreated, "")
}

func TestCreateInviteRevokeRace(t *testing.T) {
	e := newEnv(t)
	reg := e.register(e.adminInvite(), "sam", "correct horse battery")
	ownerTok := token(reg)
	ownerID := reg.body["user"].(map[string]any)["id"].(string)

	// Race POST /v1/server-invites against revoking that device. Every invite
	// request must either succeed before the revoke and then be deleted, or
	// fail with 401 unauthorized, never 500. No unused code may survive.
	for range 8 {
		li := e.login("sam", "correct horse battery")
		wantStatus(t, li, http.StatusOK, "")
		devTok := token(li)
		devID := li.str("deviceId")

		start := make(chan struct{})
		var wg sync.WaitGroup
		var inviteResp resp
		wg.Go(func() {
			<-start
			inviteResp = e.call("POST", "/v1/server-invites", devTok, nil)
		})
		wg.Go(func() {
			<-start
			wantStatus(t, e.call("DELETE", "/v1/devices/"+devID, ownerTok, nil), http.StatusNoContent, "")
		})
		close(start)
		wg.Wait()

		switch inviteResp.code {
		case http.StatusCreated:
		case http.StatusUnauthorized:
			if inviteResp.str("error") != "unauthorized" {
				t.Fatalf("401 with unexpected error %q: %s", inviteResp.str("error"), inviteResp.raw)
			}
		default:
			t.Fatalf("unexpected status %d: %s", inviteResp.code, inviteResp.raw)
		}

		// Check by created_by, not created_device_id: ON DELETE SET NULL would
		// hide an orphaned row if the invite survived the revoke.
		var survivors int
		if err := e.pool.QueryRow(context.Background(),
			`SELECT count(*) FROM server_invites WHERE created_by = $1 AND used_at IS NULL`, ownerID).Scan(&survivors); err != nil {
			t.Fatal(err)
		}
		if survivors != 0 {
			t.Fatalf("device %s left %d unused invite(s) after revoke", devID, survivors)
		}
	}
}

func TestCannotRevokeOthersDevice(t *testing.T) {
	e := newEnv(t)
	sam := e.register(e.adminInvite(), "sam", "correct horse battery")
	ria := e.register(e.adminInvite(), "ria", "correct horse battery")
	wantStatus(t, e.call("DELETE", "/v1/devices/"+sam.str("deviceId"), token(ria), nil), http.StatusNotFound, "not_found")
	wantStatus(t, e.call("DELETE", "/v1/devices/not-a-uuid", token(ria), nil), http.StatusNotFound, "not_found")
	wantStatus(t, e.call("GET", "/v1/me", token(sam), nil), http.StatusOK, "")
}

func TestLoginRateLimit(t *testing.T) {
	e := newEnv(t)
	samTok := token(e.register(e.adminInvite(), "sam", "correct horse battery"))

	// Per IP: one address spraying different usernames.
	const ip = "198.51.100.9:4000"
	for i := range 10 {
		wantStatus(t, e.login(fmt.Sprintf("guess%d", i), "wrong password", ip), http.StatusUnauthorized, "invalid_credentials")
	}
	r := e.login("guess10", "wrong password", ip)
	wantStatus(t, r, http.StatusTooManyRequests, "rate_limited")
	if r.hdr.Get("Retry-After") != "60" {
		t.Fatalf("Retry-After %q, want 60", r.hdr.Get("Retry-After"))
	}
	// Even the right password is refused while limited.
	wantStatus(t, e.login("sam", "correct horse battery", ip), http.StatusTooManyRequests, "rate_limited")

	// Per username: many addresses guessing one account. Case and spaces
	// don't make a new bucket.
	for i := range 10 {
		name := []string{"sam", "SAM", " Sam "}[i%3]
		wantStatus(t, e.login(name, "wrong password"), http.StatusUnauthorized, "invalid_credentials")
	}
	wantStatus(t, e.login("sam", "correct horse battery"), http.StatusTooManyRequests, "rate_limited")

	// Signed-in devices aren't affected.
	wantStatus(t, e.call("GET", "/v1/me", samTok, nil), http.StatusOK, "")

	// After the interval one more attempt goes through.
	e.now.Add(int64(2 * time.Minute))
	wantStatus(t, e.login("sam", "correct horse battery"), http.StatusOK, "")
	wantStatus(t, e.login("sam", "correct horse battery"), http.StatusTooManyRequests, "rate_limited")
}

func TestRegisterRateLimit(t *testing.T) {
	e := newEnv(t)
	const ip = "198.51.100.10:4000"
	for range 5 {
		r := e.call("POST", "/v1/register", "", map[string]any{
			"inviteCode": "AAAAA-AAAAA-AAAAA-AAAAA", "username": "ria", "password": "correct horse battery", "device": phone,
		}, ip)
		wantStatus(t, r, http.StatusForbidden, "invalid_invite")
	}
	r := e.call("POST", "/v1/register", "", map[string]any{
		"inviteCode": e.adminInvite(), "username": "kai", "password": "correct horse battery", "device": phone,
	}, ip)
	wantStatus(t, r, http.StatusTooManyRequests, "rate_limited")

	// Failed guesses from one IP must not lock out that username from another IP.
	wantStatus(t, e.register(e.adminInvite(), "ria", "correct horse battery"), http.StatusCreated, "")
}

func TestLastSeenUpdates(t *testing.T) {
	e := newEnv(t)
	reg := e.register(e.adminInvite(), "sam", "correct horse battery")
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE devices SET last_seen_at = now() - interval '1 hour'`); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, e.call("GET", "/v1/me", token(reg), nil), http.StatusOK, "")
	var age time.Duration
	_ = e.pool.QueryRow(ctx, `SELECT now() - last_seen_at FROM devices`).Scan(&age)
	if age > time.Minute {
		t.Fatalf("last_seen_at not refreshed, %s old", age)
	}
}

func TestCachedAuthRevokeAndLogoutImmediate(t *testing.T) {
	e := newEnv(t)
	reg := e.register(e.adminInvite(), "sam", "correct horse battery")
	wantStatus(t, reg, http.StatusCreated, "")
	tok1 := token(reg)
	dev1 := reg.str("deviceId")

	li := e.login("sam", "correct horse battery")
	wantStatus(t, li, http.StatusOK, "")
	tok2 := token(li)

	// Warm the bearer token cache for both devices.
	for range 2 {
		wantStatus(t, e.call("GET", "/v1/me", tok1, nil), http.StatusOK, "")
		wantStatus(t, e.call("GET", "/v1/me", tok2, nil), http.StatusOK, "")
	}

	// Revoking device 1 evicts its cached token immediately.
	wantStatus(t, e.call("DELETE", "/v1/devices/"+dev1, tok2, nil), http.StatusNoContent, "")
	wantStatus(t, e.call("GET", "/v1/me", tok1, nil), http.StatusUnauthorized, "unauthorized")

	// Logging out device 2 evicts its cached token immediately.
	wantStatus(t, e.call("POST", "/v1/logout", tok2, nil), http.StatusNoContent, "")
	wantStatus(t, e.call("GET", "/v1/me", tok2, nil), http.StatusUnauthorized, "unauthorized")
}
