package httpapi

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
	"github.com/shouryadixitisverycool/lite/server/internal/live"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

type syncEnv struct {
	*env
	sync *syncsvc.Service
	hub  *live.Hub
	srv  *httptest.Server
	rec  *notifyRecorder
}

// notifyRecorder passes everything to the hub and remembers NotifyPush calls,
// so tests can check who hears about a push without waiting for silence.
type notifyRecorder struct {
	*live.Hub
	mu     sync.Mutex
	nudges map[uuid.UUID]bool // owner -> whether friends are told
}

func (n *notifyRecorder) NotifyPush(owner, sourceDevice uuid.UUID, toFriends bool) {
	n.mu.Lock()
	n.nudges[owner] = n.nudges[owner] || toFriends
	n.mu.Unlock()
	n.Hub.NotifyPush(owner, sourceDevice, toFriends)
}

// take returns the calls since the last take.
func (n *notifyRecorder) take() map[uuid.UUID]bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := n.nudges
	n.nudges = map[uuid.UUID]bool{}
	return out
}

// newSyncEnv is newEnv plus the sync service, live hub and an HTTP server.
// Like newEnv it calls t.Parallel.
func newSyncEnv(t *testing.T) *syncEnv {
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
	hub := live.New(log, live.Options{
		CoalesceWindow: 100 * time.Millisecond,
		PingInterval:   time.Hour,
	})
	t.Cleanup(func() { hub.Shutdown(context.Background()) })
	if err := hub.LoadFriends(ctx, pool); err != nil {
		t.Fatal(err)
	}
	rec := &notifyRecorder{Hub: hub, nudges: map[uuid.UUID]bool{}}
	ssvc := syncsvc.New(pool, syncsvc.Options{Notifier: rec})
	e := &env{t: t, pool: pool, acc: acc}
	e.now.Store(time.Unix(1_800_000_000, 0).UnixNano())
	api := New(log, pool, Options{
		Accounts: acc,
		Sync:     ssvc,
		Live:     hub,
		Now:      func() time.Time { return time.Unix(0, e.now.Load()) },
	})
	e.api = api
	e.h = api.Handler()
	srv := httptest.NewServer(e.h)
	t.Cleanup(srv.Close)
	return &syncEnv{env: e, sync: ssvc, hub: hub, srv: srv, rec: rec}
}

func (e *syncEnv) registerUser(username string) (userID uuid.UUID, deviceID uuid.UUID, tok string) {
	e.t.Helper()
	r := e.register(e.adminInvite(), username, "correct horse battery")
	wantStatus(e.t, r, http.StatusCreated, "")
	user := r.body["user"].(map[string]any)
	uid := uuid.MustParse(user["id"].(string))
	did := uuid.MustParse(r.body["deviceId"].(string))
	return uid, did, token(r)
}

func (e *syncEnv) push(tok string, ops []map[string]any) resp {
	e.t.Helper()
	return e.call("POST", "/v1/sync/push", tok, map[string]any{"ops": ops})
}

func (e *syncEnv) pull(tok, cursor string, limit int) resp {
	e.t.Helper()
	path := "/v1/sync/pull"
	var params []string
	if cursor != "" {
		params = append(params, "cursor="+cursor)
	}
	if limit > 0 {
		params = append(params, fmt.Sprintf("limit=%d", limit))
	}
	if len(params) > 0 {
		path += "?" + strings.Join(params, "&")
	}
	return e.call("GET", path, tok, nil)
}

func (e *syncEnv) befriend(tokA, tokB string) {
	e.t.Helper()
	inv := e.call("POST", "/v1/invites", tokA, nil)
	wantStatus(e.t, inv, http.StatusCreated, "")
	acc := e.call("POST", "/v1/invites/"+inv.str("token")+"/accept", tokB, nil)
	wantStatus(e.t, acc, http.StatusOK, "")
}

func newUUID() string { return uuid.Must(uuid.NewV7()).String() }

// --- Unit tests for middleware (no database) ---

func TestProtocolHeaderMiddleware(t *testing.T) {
	a := New(slog.New(slog.DiscardHandler), fakeDB{}, Options{
		MinProtocolVersion: 2,
		MaxProtocolVersion: 3,
	})
	h := a.Handler()

	// /v1/meta is exempt from X-Lite-Protocol.
	if rec := do(t, h, "GET", "/v1/meta", nil); rec.Code != http.StatusOK {
		t.Fatalf("/v1/meta status = %d, want 200", rec.Code)
	}

	// Missing header -> 400 protocol_too_new.
	rec := do(t, h, "GET", "/v1/sync/pull", nil)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"error":"protocol_too_new"`) || !strings.Contains(rec.Body.String(), `"protocolVersion":3`) {
		t.Fatalf("missing header: %d %s", rec.Code, rec.Body)
	}

	// Non-numeric header -> 400 protocol_too_new.
	rec = do(t, h, "GET", "/v1/sync/pull", map[string]string{ProtocolHeader: "abc"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"error":"protocol_too_new"`) {
		t.Fatalf("junk header: %d %s", rec.Code, rec.Body)
	}

	// Too old -> 426 protocol_too_old.
	rec = do(t, h, "GET", "/v1/sync/pull", map[string]string{ProtocolHeader: "1"})
	if rec.Code != http.StatusUpgradeRequired || !strings.Contains(rec.Body.String(), `"error":"protocol_too_old"`) || !strings.Contains(rec.Body.String(), `"minProtocolVersion":2`) {
		t.Fatalf("too old: %d %s", rec.Code, rec.Body)
	}

	// Too new -> 400 protocol_too_new.
	rec = do(t, h, "GET", "/v1/sync/pull", map[string]string{ProtocolHeader: "4"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"error":"protocol_too_new"`) {
		t.Fatalf("too new: %d %s", rec.Code, rec.Body)
	}

	// In range passes through to mux (404 here since sync routes aren't wired on fakeDB).
	rec = do(t, h, "GET", "/v1/sync/pull", map[string]string{ProtocolHeader: "2"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("in range: %d %s, want 404", rec.Code, rec.Body)
	}
}

func TestGzipMiddlewareThreshold(t *testing.T) {
	small := strings.Repeat("a", 500)
	large := strings.Repeat("b", 2048)

	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/small" {
			_, _ = io.WriteString(w, small)
		} else {
			_, _ = io.WriteString(w, large)
		}
	}))

	// Small response (< 1 KiB) stays uncompressed.
	rec := do(t, h, "GET", "/small", map[string]string{"Accept-Encoding": "gzip"})
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" || rec.Body.String() != small {
		t.Fatalf("small: code=%d enc=%q len=%d", rec.Code, rec.Header().Get("Content-Encoding"), rec.Body.Len())
	}

	// Large response (>= 1 KiB) is gzipped when Accept-Encoding: gzip is present.
	rec = do(t, h, "GET", "/large", map[string]string{"Accept-Encoding": "deflate, gzip"})
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("large: code=%d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("missing Vary header: %v", rec.Header())
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	defer gr.Close()
	got, err := io.ReadAll(gr)
	if err != nil || string(got) != large {
		t.Fatalf("decompressed mismatch: err=%v len=%d", err, len(got))
	}

	// gzip;q=0 disables compression.
	rec = do(t, h, "GET", "/large", map[string]string{"Accept-Encoding": "gzip;q=0"})
	if rec.Header().Get("Content-Encoding") != "" || rec.Body.String() != large {
		t.Fatalf("gzip;q=0 compressed unexpectedly: enc=%q", rec.Header().Get("Content-Encoding"))
	}

	// WebSocket upgrade headers skip gzip middleware completely.
	rec = do(t, h, "GET", "/large", map[string]string{"Accept-Encoding": "gzip", "Upgrade": "websocket"})
	if rec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("websocket upgrade wrapped in gzip: %q", rec.Header().Get("Content-Encoding"))
	}
}

func TestRequestOrigin(t *testing.T) {
	tests := []struct {
		name      string
		publicURL string
		trusted   []netip.Prefix
		remote    string
		host      string
		xfp       []string
		want      string
	}{
		{
			name:      "explicit public url overrides headers",
			publicURL: "https://gym.example.com",
			remote:    "203.0.113.5:4000",
			host:      "evil.example",
			xfp:       []string{"http"},
			want:      "https://gym.example.com",
		},
		{
			name:      "explicit public url overrides missing x-forwarded-proto",
			publicURL: "https://gym.example.com:8443",
			trusted:   []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:    "172.18.0.1:45678",
			host:      "127.0.0.1:8080",
			want:      "https://gym.example.com:8443",
		},
		{
			name:   "docker private proxy trusts x-forwarded-proto when trusted proxies empty",
			remote: "172.18.0.3:45678",
			host:   "lite.example.com",
			xfp:    []string{"https"},
			want:   "https://lite.example.com",
		},
		{
			name:   "public internet peer cannot spoof x-forwarded-proto",
			remote: "203.0.113.5:4000",
			host:   "lite.example.com",
			xfp:    []string{"https"},
			want:   "http://lite.example.com",
		},
		{
			name:    "explicit trusted proxies restricts private peers too",
			trusted: []netip.Prefix{netip.MustParsePrefix("10.0.0.1/32")},
			remote:  "172.18.0.3:45678",
			host:    "lite.example.com",
			xfp:     []string{"https"},
			want:    "http://lite.example.com",
		},
		{
			name:    "explicit trusted proxy accepted",
			trusted: []netip.Prefix{netip.MustParsePrefix("10.0.0.1/32")},
			remote:  "10.0.0.1:45678",
			host:    "lite.example.com",
			xfp:     []string{"https"},
			want:    "https://lite.example.com",
		},
		{
			name:    "ipv4-mapped ipv6 trusted proxy accepted",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "[::ffff:172.18.0.1]:45678",
			host:    "lite.example.com",
			xfp:     []string{"HTTPS"},
			want:    "https://lite.example.com",
		},
		{
			name:    "last x-forwarded-proto entry wins in comma list",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "172.18.0.1:45678",
			host:    "lite.example.com",
			xfp:     []string{"http, https"},
			want:    "https://lite.example.com",
		},
		{
			name:    "last x-forwarded-proto header wins across multiple headers",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "172.18.0.1:45678",
			host:    "lite.example.com",
			xfp:     []string{"http", "https"},
			want:    "https://lite.example.com",
		},
		{
			name:    "client cannot spoof https before an http trusted proxy",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "172.18.0.1:45678",
			host:    "lite.example.com",
			xfp:     []string{"https, http"},
			want:    "http://lite.example.com",
		},
		{
			name:    "missing x-forwarded-proto from trusted proxy stays http",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "172.18.0.1:45678",
			host:    "localhost:8080",
			want:    "http://localhost:8080",
		},
		{
			name:    "empty x-forwarded-proto header from trusted proxy stays http",
			trusted: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
			remote:  "172.18.0.1:45678",
			host:    "localhost:8080",
			xfp:     []string{"", " , "},
			want:    "http://localhost:8080",
		},
		{
			name:   "last x-forwarded-proto entry wins when trusted proxies empty for private peer",
			remote: "172.18.0.3:45678",
			host:   "lite.example.com",
			xfp:    []string{"http, https"},
			want:   "https://lite.example.com",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := New(slog.New(slog.DiscardHandler), fakeDB{}, Options{
				PublicURL:      tt.publicURL,
				TrustedProxies: tt.trusted,
			})
			req := httptest.NewRequest(http.MethodPost, "/v1/invites", nil)
			req.RemoteAddr = tt.remote
			req.Host = tt.host
			for _, v := range tt.xfp {
				req.Header.Add("X-Forwarded-Proto", v)
			}
			if got := a.requestOrigin(req); got != tt.want {
				t.Fatalf("requestOrigin() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestInviteRedirectUsesForwardedProtoAndPublicURL(t *testing.T) {
	tok := strings.Repeat("a", 43)

	t.Run("trusted proxy x-forwarded-proto", func(t *testing.T) {
		a := New(slog.New(slog.DiscardHandler), fakeDB{}, Options{
			TrustedProxies: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")},
		})
		req := httptest.NewRequest(http.MethodGet, "/i/"+tok, nil)
		req.SetPathValue("token", tok)
		req.RemoteAddr = "172.18.0.1:45678"
		req.Host = "lite.example.com"
		req.Header.Add("X-Forwarded-Proto", "http")
		req.Header.Add("X-Forwarded-Proto", "https")
		rec := httptest.NewRecorder()
		a.inviteRedirect(rec, req)
		want := "lite://invite?server=https%3A%2F%2Flite.example.com&token=" + tok
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != want {
			t.Fatalf("redirect = %d %q, want 302 %q", rec.Code, rec.Header().Get("Location"), want)
		}
	})

	t.Run("public url overrides host and missing proto", func(t *testing.T) {
		a := New(slog.New(slog.DiscardHandler), fakeDB{}, Options{
			PublicURL: "https://mybox.tailnet.ts.net:8443",
		})
		req := httptest.NewRequest(http.MethodGet, "/i/"+tok, nil)
		req.SetPathValue("token", tok)
		req.RemoteAddr = "172.18.0.1:45678"
		req.Host = "127.0.0.1:8080"
		rec := httptest.NewRecorder()
		a.inviteRedirect(rec, req)
		want := "lite://invite?server=https%3A%2F%2Fmybox.tailnet.ts.net%3A8443&token=" + tok
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != want {
			t.Fatalf("redirect = %d %q, want 302 %q", rec.Code, rec.Header().Get("Location"), want)
		}
	})
}

// --- Full Postgres 18 integration tests ---

func TestPushPullAllEntitiesAndIdempotency(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")

	// First pull sees registration profile at rev 1.
	p0 := e.pull(samTok, "", 0)
	wantStatus(t, p0, http.StatusOK, "")
	if p0.body["reset"] != false || p0.body["hasMore"] != false {
		t.Fatalf("first pull flags: reset=%v hasMore=%v", p0.body["reset"], p0.body["hasMore"])
	}
	prof := p0.body["profile"].(map[string]any)
	if prof["id"] != samID.String() || prof["displayName"] != "sam" || prof["weightUnit"] != "kg" {
		t.Fatalf("initial profile = %v", prof)
	}
	if _, err := time.Parse("2006-01-02T15:04:05.000Z", p0.str("serverTime")); err != nil {
		t.Fatalf("serverTime format %q: %v", p0.str("serverTime"), err)
	}

	// Fast path when nothing changed.
	c0 := p0.str("cursor")
	fp := e.pull(samTok, c0, 0)
	wantStatus(t, fp, http.StatusOK, "")
	if fp.body["profile"] != nil || fp.body["hasMore"] != false || len(fp.body["workouts"].([]any)) != 0 {
		t.Fatalf("fast path returned data: %v", fp.body)
	}

	// Push all self entities in one batch: profile patch, customExercise, routineFolder,
	// routine, bodyWeight, workout, entry, two sets (one completed with PR + RPE, one planned).
	exID := newUUID()
	folderID := newUUID()
	routineID := newUUID()
	bwID := newUUID()
	wID := newUUID()
	eID := newUUID()
	s1ID := newUUID()
	s2ID := newUUID()

	ops := []map[string]any{
		{
			"opId": newUUID(), "entity": "profile", "id": samID.String(), "kind": "upsert",
			"fields": map[string]any{"displayName": "Sammy", "weightUnit": "lb"},
		},
		{
			"opId": newUUID(), "entity": "customExercise", "id": exID, "kind": "upsert",
			"fields": map[string]any{
				"name": "Cable Fly", "kind": "weightReps", "equipment": "cable",
				"primaryMuscles": []string{"chest"}, "secondaryMuscles": []string{"shoulders"},
			},
		},
		{
			"opId": newUUID(), "entity": "routineFolder", "id": folderID, "kind": "upsert",
			"fields": map[string]any{"name": "PPL", "position": 0},
		},
		{
			"opId": newUUID(), "entity": "routine", "id": routineID, "kind": "upsert",
			"fields": map[string]any{
				"name": "Push A", "folderId": folderID, "position": 0, "notes": "Heavy day",
				"exercises": []map[string]any{
					{
						"exerciseId": exID, "supersetGroup": nil, "restSeconds": 120, "notes": nil,
						"sets": []map[string]any{
							{"type": "warmup", "weightG": 20000, "reps": 12},
							{"type": "normal", "weightG": 40000, "reps": 8},
						},
					},
				},
			},
		},
		{
			"opId": newUUID(), "entity": "bodyWeight", "id": bwID, "kind": "upsert",
			"fields": map[string]any{"measuredAt": "2026-12-15T07:00:00.000Z", "weightG": 78500},
		},
		{
			"opId": newUUID(), "entity": "workout", "id": wID, "kind": "upsert",
			"fields": map[string]any{
				"title": "Push", "notes": "Felt strong", "startedAt": "2026-12-15T09:00:00.000Z",
				"routineId": routineID, "source": "app",
			},
		},
		{
			"opId": newUUID(), "entity": "exerciseEntry", "id": eID, "kind": "upsert",
			"fields": map[string]any{"workoutId": wID, "exerciseId": exID, "position": 0, "restSeconds": 90},
		},
		{
			"opId": newUUID(), "entity": "set", "id": s1ID, "kind": "upsert",
			"fields": map[string]any{
				"workoutId": wID, "entryId": eID, "position": 0, "type": "normal",
				"weightG": 100000, "reps": 5, "rpe": 8.5,
				"completedAt": "2026-12-15T09:05:00.000Z", "prKinds": []string{"weight", "oneRm"},
			},
		},
		{
			"opId": newUUID(), "entity": "set", "id": s2ID, "kind": "upsert",
			"fields": map[string]any{
				"workoutId": wID, "entryId": eID, "position": 1, "weightG": 100000, "reps": 5,
			},
		},
	}

	pr1 := e.push(samTok, ops)
	wantStatus(t, pr1, http.StatusOK, "")
	if pr1.body["rev"] != float64(2) {
		t.Fatalf("rev = %v, want 2", pr1.body["rev"])
	}
	for i, r := range pr1.body["results"].([]any) {
		if r.(map[string]any)["status"] != "applied" {
			t.Fatalf("op %d = %v", i, r)
		}
	}

	// Retry exact same batch -> all duplicate, rev stays 2.
	prDup := e.push(samTok, ops)
	wantStatus(t, prDup, http.StatusOK, "")
	if prDup.body["rev"] != float64(2) {
		t.Fatalf("dup rev = %v, want 2", prDup.body["rev"])
	}
	for i, r := range prDup.body["results"].([]any) {
		if r.(map[string]any)["status"] != "duplicate" {
			t.Fatalf("dup op %d = %v", i, r)
		}
	}

	// Partial patch on s1 (change reps only, clear notes on workout): weightG & rpe stay intact.
	prPatch := e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "set", "id": s1ID, "kind": "upsert", "fields": map[string]any{"reps": 6}},
		{"opId": newUUID(), "entity": "workout", "id": wID, "kind": "upsert", "fields": map[string]any{"notes": nil}},
	})
	wantStatus(t, prPatch, http.StatusOK, "")
	if prPatch.body["rev"] != float64(3) {
		t.Fatalf("patch rev = %v, want 3", prPatch.body["rev"])
	}

	// Pull since c0 returns every updated entity.
	p1 := e.pull(samTok, c0, 0)
	wantStatus(t, p1, http.StatusOK, "")
	if p1.body["profile"].(map[string]any)["displayName"] != "Sammy" {
		t.Fatalf("profile not updated: %v", p1.body["profile"])
	}
	if len(p1.body["customExercises"].([]any)) != 1 || len(p1.body["routines"].([]any)) != 1 ||
		len(p1.body["routineFolders"].([]any)) != 1 || len(p1.body["bodyWeights"].([]any)) != 1 {
		t.Fatalf("missing entities in pull: %s", p1.raw)
	}
	ws := p1.body["workouts"].([]any)
	if len(ws) != 1 {
		t.Fatalf("workouts len = %d", len(ws))
	}
	w := ws[0].(map[string]any)
	if w["notes"] != nil {
		t.Fatalf("notes not cleared: %v", w["notes"])
	}
	entries := w["entries"].([]any)
	sets := entries[0].(map[string]any)["sets"].([]any)
	if len(sets) != 2 {
		t.Fatalf("self should see both completed and planned sets, got %d", len(sets))
	}
	s1 := sets[0].(map[string]any)
	if s1["reps"] != float64(6) || s1["weightG"] != float64(100000) || s1["rpe"] != float64(8.5) {
		t.Fatalf("partial patch broke other fields: %v", s1)
	}
}

func TestPushValidationOrderRejectionsAndCurrent(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	_, _, riaTok := e.registerUser("ria")

	// Request-level errors.
	wantStatus(t, e.call("POST", "/v1/sync/push", samTok, "not-json-obj"), http.StatusBadRequest, "bad_request")
	wantStatus(t, e.call("POST", "/v1/sync/push", samTok, map[string]any{}), http.StatusBadRequest, "bad_request")
	wantStatus(t, e.call("POST", "/v1/sync/push", samTok, map[string]any{
		"ops": []map[string]any{{"opId": "not-a-uuid", "entity": "workout"}},
	}), http.StatusBadRequest, "bad_request")

	tooMany := make([]map[string]any, 201)
	for i := range tooMany {
		tooMany[i] = map[string]any{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "delete"}
	}
	wantStatus(t, e.push(samTok, tooMany), http.StatusRequestEntityTooLarge, "too_large")

	// Body over 1 MiB -> 413 too_large.
	hugeReq := httptest.NewRequest(http.MethodPost, "/v1/sync/push", bytes.NewReader(bytes.Repeat([]byte("a"), syncsvc.MaxPushBodyBytes+10)))
	hugeReq.Header.Set(ProtocolHeader, "1")
	hugeReq.Header.Set("Authorization", "Bearer "+samTok)
	hugeRec := httptest.NewRecorder()
	e.h.ServeHTTP(hugeRec, hugeReq)
	if hugeRec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(hugeRec.Body.String(), `"error":"too_large"`) {
		t.Fatalf("huge push body = %d %s", hugeRec.Code, hugeRec.Body)
	}

	// Create a workout + entry + completed set owned by Sam, and one owned by Ria.
	samW, samE, samS := newUUID(), newUUID(), newUUID()
	riaW, riaE, riaS := newUUID(), newUUID(), newUUID()
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "upsert",
			"fields": map[string]any{"title": "Sam Push", "startedAt": "2026-12-15T09:00:00.000Z"}},
		{"opId": newUUID(), "entity": "exerciseEntry", "id": samE, "kind": "upsert",
			"fields": map[string]any{"workoutId": samW, "exerciseId": newUUID(), "position": 0}},
		{"opId": newUUID(), "entity": "set", "id": samS, "kind": "upsert",
			"fields": map[string]any{"workoutId": samW, "entryId": samE, "position": 0, "reps": 5, "completedAt": "2026-12-15T09:05:00.000Z"}},
	}), http.StatusOK, "")
	wantStatus(t, e.push(riaTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": riaW, "kind": "upsert",
			"fields": map[string]any{"title": "Ria Pull", "startedAt": "2026-12-15T09:00:00.000Z"}},
		{"opId": newUUID(), "entity": "exerciseEntry", "id": riaE, "kind": "upsert",
			"fields": map[string]any{"workoutId": riaW, "exerciseId": newUUID(), "position": 0}},
		{"opId": newUUID(), "entity": "set", "id": riaS, "kind": "upsert",
			"fields": map[string]any{"workoutId": riaW, "entryId": riaE, "position": 0, "reps": 8, "completedAt": "2026-12-15T09:05:00.000Z"}},
	}), http.StatusOK, "")

	// Test every validation order in one push, plus verify `current` reflects a
	// later op in the SAME push!
	rejOpID := newUUID()
	bigFields := map[string]any{"notes": strings.Repeat("x", 17*1024)}
	res := e.push(samTok, []map[string]any{
		// 0: Order 1 too_large
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "upsert", "fields": bigFields},
		// 1: Order 2 invalid (delete non-deletable profile)
		{"opId": newUUID(), "entity": "profile", "id": samID.String(), "kind": "delete"},
		// 2: Order 3 forbidden (write Ria's workout; current must be null)
		{"opId": newUUID(), "entity": "workout", "id": riaW, "kind": "upsert", "fields": map[string]any{"title": "Stolen"}},
		// 3: Order 3 forbidden (react to non-friend Ria)
		{"opId": newUUID(), "entity": "reaction", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"workoutId": riaW, "setId": riaS}},
		// 4: Order 5 not_found (new workout missing required startedAt)
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert", "fields": map[string]any{"title": "No Start"}},
		// 5: Order 6 invalid (bad RPE 8.3 on Sam's set; current should be whole Sam workout INCLUDING op 7's title update!)
		{"opId": rejOpID, "entity": "set", "id": samS, "kind": "upsert", "fields": map[string]any{"rpe": 8.3}},
		// 6: Order 6 invalid (react to own set -> invalid, NOT forbidden)
		{"opId": newUUID(), "entity": "reaction", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"workoutId": samW, "setId": samS}},
		// 7: Valid op LATER in the same push updating Sam's workout title
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "upsert", "fields": map[string]any{"title": "Sam Push Updated"}},
		// 8: Order 2 invalid (delete with unexpected fields) — must not delete samW!
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "delete", "fields": map[string]any{"title": "x"}},
		// 9: Order 2 invalid (valid entity + id, bogus kind) — current must still return Sam's updated workout!
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "bogus"},
	})
	wantStatus(t, res, http.StatusOK, "")
	results := res.body["results"].([]any)

	checkRej := func(idx int, code string) map[string]any {
		t.Helper()
		m := results[idx].(map[string]any)
		if m["status"] != "rejected" || m["code"] != code {
			t.Fatalf("op %d = %v, want rejected/%s", idx, m, code)
		}
		return m
	}
	checkRej(0, "too_large")
	checkRej(1, "invalid")
	r2 := checkRej(2, "forbidden")
	if r2["current"] != nil {
		t.Fatalf("forbidden leaked current: %v", r2["current"])
	}
	checkRej(3, "forbidden")
	checkRej(4, "not_found")
	r5 := checkRej(5, "invalid")
	curW, ok := r5["current"].(map[string]any)
	if !ok || curW["id"] != samW || curW["title"] != "Sam Push Updated" {
		t.Fatalf("op 5 current did not reflect post-batch state: %v", r5["current"])
	}
	checkRej(6, "invalid")
	if results[7].(map[string]any)["status"] != "applied" {
		t.Fatalf("op 7 = %v, want applied", results[7])
	}
	r8 := checkRej(8, "invalid")
	if r8["current"] == nil || r8["current"].(map[string]any)["id"] != samW {
		t.Fatalf("malformed delete mutated or dropped current: %v", r8)
	}
	r9 := checkRej(9, "invalid")
	if r9["current"] == nil || r9["current"].(map[string]any)["title"] != "Sam Push Updated" {
		t.Fatalf("invalid kind lost current: %v", r9)
	}

	// Intra-batch duplicate opId: first applies, second returns duplicate.
	dupOp := newUUID()
	intra := e.push(samTok, []map[string]any{
		{"opId": dupOp, "entity": "workout", "id": samW, "kind": "upsert", "fields": map[string]any{"title": "Once"}},
		{"opId": dupOp, "entity": "workout", "id": samW, "kind": "upsert", "fields": map[string]any{"title": "Twice"}},
	})
	wantStatus(t, intra, http.StatusOK, "")
	iRes := intra.body["results"].([]any)
	if iRes[0].(map[string]any)["status"] != "applied" || iRes[1].(map[string]any)["status"] != "duplicate" {
		t.Fatalf("intra-batch duplicate = %v", iRes)
	}

	// Re-sending rejected opId returns stored rejection + freshly loaded current ("Once").
	replay := e.push(samTok, []map[string]any{
		{"opId": rejOpID, "entity": "set", "id": samS, "kind": "upsert", "fields": map[string]any{"rpe": 8.3}},
	})
	wantStatus(t, replay, http.StatusOK, "")
	rm := replay.body["results"].([]any)[0].(map[string]any)
	if rm["status"] != "rejected" || rm["code"] != "invalid" || rm["current"].(map[string]any)["title"] != "Once" {
		t.Fatalf("replayed rejection = %v", rm)
	}

	// Top-down delete cascade and deletedEntity reporting.
	delRes := e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "delete"},
		// Patching child set in same batch reports deletedEntity: "workout".
		{"opId": newUUID(), "entity": "set", "id": samS, "kind": "upsert", "fields": map[string]any{"reps": 10}},
		// Deleting an already-deleted workout or unknown ID is applied.
		{"opId": newUUID(), "entity": "workout", "id": samW, "kind": "delete"},
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "delete"},
	})
	wantStatus(t, delRes, http.StatusOK, "")
	dResults := delRes.body["results"].([]any)
	if dResults[0].(map[string]any)["status"] != "applied" {
		t.Fatalf("delete workout = %v", dResults[0])
	}
	childRej := dResults[1].(map[string]any)
	if childRej["code"] != "deleted" || childRej["deletedEntity"] != "workout" || childRej["deletedId"] != samW || childRej["current"] != nil {
		t.Fatalf("child after workout delete = %v", childRej)
	}
	if dResults[2].(map[string]any)["status"] != "applied" || dResults[3].(map[string]any)["status"] != "applied" {
		t.Fatalf("idempotent deletes failed: %v %v", dResults[2], dResults[3])
	}

	// A deleted workout looks like any other one Ria can't see: `forbidden`, not
	// `deleted`.
	e.befriend(samTok, riaTok)
	reactDel := e.push(riaTok, []map[string]any{
		{"opId": newUUID(), "entity": "reaction", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"workoutId": samW, "setId": samS}},
	})
	wantStatus(t, reactDel, http.StatusOK, "")
	rd := reactDel.body["results"].([]any)[0].(map[string]any)
	if rd["status"] != "rejected" || rd["code"] != "forbidden" {
		t.Fatalf("reaction to deleted workout = %v, want forbidden", rd)
	}
}

func TestSides(t *testing.T) {
	e := newSyncEnv(t)
	e.proto = "2"
	_, _, samTok := e.registerUser("sam")
	_, _, riaTok := e.registerUser("ria")
	e.befriend(samTok, riaTok)

	upsert := func(entity, id string, fields map[string]any) map[string]any {
		return map[string]any{"opId": newUUID(), "entity": entity, "id": id, "kind": "upsert", "fields": fields}
	}
	apply := func(ops ...map[string]any) {
		t.Helper()
		r := e.push(samTok, ops)
		wantStatus(t, r, http.StatusOK, "")
		for i, res := range r.body["results"].([]any) {
			if res.(map[string]any)["status"] != "applied" {
				t.Fatalf("op %d = %v", i, res)
			}
		}
	}
	// sidesIn maps every entry and custom exercise ID in a pull to its sides.
	// A row without the key fails, since null has to be sent as null.
	sidesIn := func(r resp) map[string]any {
		t.Helper()
		wantStatus(t, r, http.StatusOK, "")
		out := map[string]any{}
		add := func(row any) {
			m := row.(map[string]any)
			v, ok := m["sides"]
			if !ok {
				t.Fatalf("row has no sides: %v", m)
			}
			out[m["id"].(string)] = v
		}
		for _, ce := range r.body["customExercises"].([]any) {
			add(ce)
		}
		for _, w := range r.body["workouts"].([]any) {
			for _, en := range w.(map[string]any)["entries"].([]any) {
				add(en)
			}
		}
		return out
	}
	// want checks what Sam and his friend Ria each get from a full pull.
	want := func(id string, sides any) {
		t.Helper()
		for name, tok := range map[string]string{"sam": samTok, "ria": riaTok} {
			got, ok := sidesIn(e.pull(tok, "", 0))[id]
			if !ok || got != sides {
				t.Fatalf("%s sees sides %v (present %v), want %v", name, got, ok, sides)
			}
		}
	}

	// Creates: left out, null and set.
	ceDefault, ceTwo := newUUID(), newUUID()
	wID, eShare, eDefault, eNull, eOne, eTwo := newUUID(), newUUID(), newUUID(), newUUID(), newUUID(), newUUID()
	apply(
		upsert("customExercise", ceDefault, map[string]any{"name": "Belt Squat", "kind": "weightReps"}),
		upsert("customExercise", ceTwo, map[string]any{"name": "Cable Curl", "kind": "weightReps", "sides": 2}),
		upsert("workout", wID, map[string]any{"title": "Arms", "startedAt": "2026-12-15T09:00:00.000Z"}),
	)
	entry := func(id string, position int, extra map[string]any) {
		t.Helper()
		fields := map[string]any{"workoutId": wID, "exerciseId": ceTwo, "position": position}
		for k, v := range extra {
			fields[k] = v
		}
		apply(
			upsert("exerciseEntry", id, fields),
			// Friends only get entries with a completed set.
			upsert("set", newUUID(), map[string]any{
				"workoutId": wID, "entryId": id, "position": 0, "weightG": 12500, "reps": 10,
				"completedAt": "2026-12-15T09:05:00.000Z",
			}),
		)
	}
	entry(eDefault, 0, nil)
	entry(eNull, 1, map[string]any{"sides": nil})
	entry(eOne, 2, map[string]any{"sides": 1})
	entry(eTwo, 3, map[string]any{"sides": 2})
	// Friends only get custom exercises that a visible workout uses.
	apply(
		upsert("exerciseEntry", eShare, map[string]any{"workoutId": wID, "exerciseId": ceDefault, "position": 9}),
		upsert("set", newUUID(), map[string]any{
			"workoutId": wID, "entryId": eShare, "position": 0, "reps": 5, "completedAt": "2026-12-15T09:06:00.000Z",
		}),
	)
	want(ceDefault, float64(1))
	want(ceTwo, float64(2))
	want(eDefault, nil)
	want(eNull, nil)
	want(eOne, float64(1))
	want(eTwo, float64(2))

	// Patches: change, leave alone, clear. Each reaches an incremental pull.
	cursor := e.pull(riaTok, "", 0).str("cursor")
	apply(
		upsert("customExercise", ceDefault, map[string]any{"sides": 2}),
		upsert("customExercise", ceTwo, map[string]any{"name": "Cable Curl, one arm"}),
		upsert("exerciseEntry", eDefault, map[string]any{"sides": 2}),
		upsert("exerciseEntry", eOne, map[string]any{"restSeconds": 60}),
		upsert("exerciseEntry", eTwo, map[string]any{"sides": nil}),
	)
	patched := map[string]any{
		ceDefault: float64(2), ceTwo: float64(2),
		eDefault: float64(2), eNull: nil, eOne: float64(1), eTwo: nil, eShare: nil,
	}
	if got := sidesIn(e.pull(riaTok, cursor, 0)); !maps.Equal(got, patched) {
		t.Fatalf("incremental pull after patches = %v, want %v", got, patched)
	}

	// Invalid values are rejected, and `current` carries the stored value.
	reject := func(entity, id string, bad any) map[string]any {
		t.Helper()
		r := e.push(samTok, []map[string]any{upsert(entity, id, map[string]any{"sides": bad})})
		wantStatus(t, r, http.StatusOK, "")
		m := r.body["results"].([]any)[0].(map[string]any)
		if m["status"] != "rejected" || m["code"] != "invalid" {
			t.Fatalf("%s sides %v = %v, want rejected/invalid", entity, bad, m)
		}
		return m["current"].(map[string]any)
	}
	for _, bad := range []any{0, 3, -1, 1.5, "2", "", true, []int{2}} {
		cur := reject("exerciseEntry", eOne, bad)
		if got := cur["entries"].([]any)[2].(map[string]any); got["id"] != eOne || got["sides"] != float64(1) {
			t.Fatalf("current entry = %v", got)
		}
		reject("customExercise", ceTwo, bad)
	}
	if cur := reject("customExercise", ceTwo, nil); cur["sides"] != float64(2) {
		t.Fatalf("current custom exercise = %v", cur)
	}

	// A v1 client still syncs. Its patches keep values it doesn't know about,
	// and its creates get the defaults.
	e.proto = "1"
	ceV1, eV1 := newUUID(), newUUID()
	apply(
		upsert("customExercise", ceV1, map[string]any{"name": "Sled Push", "kind": "weightReps", "archived": false}),
		upsert("customExercise", ceTwo, map[string]any{"archived": true}),
		upsert("exerciseEntry", eOne, map[string]any{"restSeconds": 90, "notes": "slow"}),
	)
	entry(eV1, 4, map[string]any{"restSeconds": nil, "notes": nil})
	if got := sidesIn(e.pull(samTok, "", 0))[ceV1]; got != float64(1) {
		t.Fatalf("custom exercise from a v1 client has sides %v, want 1", got)
	}
	want(ceTwo, float64(2))
	want(eOne, float64(1))
	want(eV1, nil)
}

// TestSplitSets checks the left and right side of a set, and the right sides of a routine's planned sets.
func TestSplitSets(t *testing.T) {
	e := newSyncEnv(t)
	e.proto = strconv.Itoa(version.ProtocolVersion)
	_, _, samTok := e.registerUser("sam")
	_, _, riaTok := e.registerUser("ria")
	e.befriend(samTok, riaTok)

	push := func(entity, id string, fields map[string]any) map[string]any {
		t.Helper()
		r := e.push(samTok, []map[string]any{{"opId": newUUID(), "entity": entity, "id": id, "kind": "upsert", "fields": fields}})
		wantStatus(t, r, http.StatusOK, "")
		return r.body["results"].([]any)[0].(map[string]any)
	}
	apply := func(entity, id string, fields map[string]any) {
		t.Helper()
		if res := push(entity, id, fields); res["status"] != "applied" {
			t.Fatalf("push %v = %v", fields, res)
		}
	}
	// want checks the set in a full pull. A key must be there even when null.
	want := func(tok, id string, fields map[string]any) {
		t.Helper()
		r := e.pull(tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		for _, w := range r.body["workouts"].([]any) {
			for _, en := range w.(map[string]any)["entries"].([]any) {
				for _, st := range en.(map[string]any)["sets"].([]any) {
					m := st.(map[string]any)
					if m["id"] != id {
						continue
					}
					for k, v := range fields {
						if got, ok := m[k]; !ok || got != v {
							t.Fatalf("%s = %v (present %v), want %v", k, got, ok, v)
						}
					}
					return
				}
			}
		}
		t.Fatalf("set %s not in pull", id)
	}

	const left, right = "2026-12-15T09:05:00.000Z", "2026-12-15T09:06:00.000Z"
	workout, entry, set := newUUID(), newUUID(), newUUID()
	apply("workout", workout, map[string]any{"title": "Arms", "startedAt": "2026-12-15T09:00:00.000Z"})
	apply("exerciseEntry", entry, map[string]any{"workoutId": workout, "exerciseId": newUUID(), "position": 0})
	apply("set", set, map[string]any{"workoutId": workout, "entryId": entry, "position": 0, "weightG": 20000, "reps": 8, "completedAt": left})
	even := map[string]any{"side": nil, "otherWeightG": nil, "otherReps": nil, "otherCompletedAt": nil}
	want(samTok, set, even)
	want(riaTok, set, even)

	// The right is still planned, so only its owner gets the numbers.
	apply("set", set, map[string]any{"side": "left", "otherWeightG": 18000, "otherReps": 7})
	want(samTok, set, map[string]any{"side": "left", "otherWeightG": 18000.0, "otherReps": 7.0, "otherCompletedAt": nil})
	want(riaTok, set, map[string]any{"side": "left", "weightG": 20000.0, "otherWeightG": nil, "otherReps": nil, "otherCompletedAt": nil})

	apply("set", set, map[string]any{"otherCompletedAt": right})
	for _, tok := range []string{samTok, riaTok} {
		want(tok, set, map[string]any{"side": "left", "completedAt": left, "otherWeightG": 18000.0, "otherReps": 7.0, "otherCompletedAt": right})
	}

	// An older app edits the side it knows and leaves the other alone.
	e.proto = "1"
	apply("set", set, map[string]any{"weightG": 22000, "reps": 6})
	e.proto = strconv.Itoa(version.ProtocolVersion)
	want(samTok, set, map[string]any{"weightG": 22000.0, "reps": 6.0, "side": "left", "otherWeightG": 18000.0, "otherReps": 7.0, "otherCompletedAt": right})

	// A set made with both sides at once.
	both := newUUID()
	apply("set", both, map[string]any{
		"workoutId": workout, "entryId": entry, "position": 1, "weightG": 18000, "reps": 7, "completedAt": left,
		"side": "right", "otherWeightG": 20000, "otherReps": 8, "otherCompletedAt": right,
	})
	want(riaTok, both, map[string]any{"side": "right", "weightG": 18000.0, "otherWeightG": 20000.0, "otherReps": 8.0, "otherCompletedAt": right})

	for _, only := range []string{"leftOnly", "rightOnly"} {
		apply("set", both, map[string]any{"side": only, "otherWeightG": nil, "otherReps": nil, "otherCompletedAt": nil})
		want(riaTok, both, map[string]any{"side": only, "otherCompletedAt": nil})
	}
	apply("set", both, map[string]any{"side": nil})
	want(riaTok, both, even)

	for _, bad := range []map[string]any{
		{"side": "both"}, {"side": "LEFT"}, {"side": 1}, {"side": ""},
		{"otherWeightG": 1_000_001}, {"otherWeightG": -500_001}, {"otherWeightG": 1.5},
		{"otherReps": -1}, {"otherReps": 1001}, {"otherReps": "8"},
		{"otherCompletedAt": "yesterday"}, {"otherCompletedAt": 1},
	} {
		if res := push("set", set, bad); res["code"] != "invalid" {
			t.Fatalf("%v = %v, want invalid", bad, res)
		}
	}

	// Routines.
	rightSides := func(id string) []any {
		t.Helper()
		for _, row := range e.pull(samTok, "", 0).body["routines"].([]any) {
			if m := row.(map[string]any); m["id"] == id {
				return m["rightSides"].([]any)
			}
		}
		t.Fatalf("routine %s not in pull", id)
		return nil
	}
	routine, exercise := newUUID(), newUUID()
	apply("routine", routine, map[string]any{"name": "Arms", "position": 0, "exercises": []any{}})
	if got := rightSides(routine); len(got) != 0 {
		t.Fatalf("new routine has rightSides %v", got)
	}
	item := map[string]any{"exerciseId": exercise, "setNumber": 1, "weightG": 20000, "reps": 8, "rightWeightG": 18000, "rightReps": nil}
	apply("routine", routine, map[string]any{"rightSides": []any{item}})
	e.proto = "1"
	apply("routine", routine, map[string]any{"name": "Arms A", "exercises": []any{}})
	e.proto = strconv.Itoa(version.ProtocolVersion)
	got := rightSides(routine)
	wantItem := map[string]any{"exerciseId": exercise, "setNumber": 1.0, "weightG": 20000.0, "reps": 8.0, "rightWeightG": 18000.0, "rightReps": nil}
	if len(got) != 1 || !maps.Equal(got[0].(map[string]any), wantItem) {
		t.Fatalf("rightSides = %v, want %v", got, wantItem)
	}
	change := func(k string, v any) []any {
		m := maps.Clone(item)
		m[k] = v
		return []any{m}
	}
	for _, bad := range []any{
		nil, 1, map[string]any{}, []any{1}, []any{map[string]any{"exerciseId": exercise}}, []any{map[string]any{"setNumber": 1}},
		change("exerciseId", "x"), change("setNumber", 0), change("setNumber", nil), change("weightG", 1_000_001),
		change("reps", -1), change("rightWeightG", "18"), change("rightReps", 1001), change("side", "right"),
	} {
		res := push("routine", routine, map[string]any{"rightSides": bad})
		if res["code"] != "invalid" {
			t.Fatalf("rightSides %v = %v, want invalid", bad, res)
		}
		if cur := res["current"].(map[string]any)["rightSides"].([]any); len(cur) != 1 {
			t.Fatalf("current rightSides = %v", cur)
		}
	}
	apply("routine", routine, map[string]any{"rightSides": []any{}})
	if got := rightSides(routine); len(got) != 0 {
		t.Fatalf("cleared rightSides = %v", got)
	}
}

func TestRoutineWeekdays(t *testing.T) {
	e := newSyncEnv(t)
	e.proto = strconv.Itoa(version.ProtocolVersion)
	_, _, tok := e.registerUser("sam")

	push := func(id string, fields map[string]any) map[string]any {
		t.Helper()
		r := e.push(tok, []map[string]any{{"opId": newUUID(), "entity": "routine", "id": id, "kind": "upsert", "fields": fields}})
		wantStatus(t, r, http.StatusOK, "")
		return r.body["results"].([]any)[0].(map[string]any)
	}
	apply := func(id string, fields map[string]any) {
		t.Helper()
		if res := push(id, fields); res["status"] != "applied" {
			t.Fatalf("push %v = %v", fields, res)
		}
	}
	create := func(extra map[string]any) string {
		t.Helper()
		id := newUUID()
		fields := map[string]any{"name": "Push", "position": 0, "exercises": []any{}}
		maps.Copy(fields, extra)
		apply(id, fields)
		return id
	}
	// want checks a full pull.
	want := func(id string, days ...any) {
		t.Helper()
		r := e.pull(tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		for _, row := range r.body["routines"].([]any) {
			m := row.(map[string]any)
			if m["id"] != id {
				continue
			}
			got, ok := m["weekdays"].([]any)
			if !ok || !slices.Equal(got, days) {
				t.Fatalf("weekdays = %v, want %v", m["weekdays"], days)
			}
			return
		}
		t.Fatalf("routine %s not in pull", id)
	}

	// Creates: left out, empty, and out of order.
	want(create(nil))
	want(create(map[string]any{"weekdays": []int{}}))
	id := create(map[string]any{"weekdays": []int{7, 1, 4}})
	want(id, 1.0, 4.0, 7.0)

	// Every invalid value is rejected, and `current` carries the stored days.
	for _, bad := range []any{nil, 1, "1", true, map[string]any{}, []any{0}, []any{8}, []any{-1}, []any{1.5}, []any{"1"}, []any{nil}, []any{[]int{1}}, []any{2, 2}, []any{1, 2, 3, 4, 5, 6, 7, 1}} {
		res := push(id, map[string]any{"weekdays": bad})
		if res["status"] != "rejected" || res["code"] != "invalid" {
			t.Fatalf("weekdays %v = %v, want rejected/invalid", bad, res)
		}
		if got := res["current"].(map[string]any)["weekdays"]; !slices.Equal(got.([]any), []any{1.0, 4.0, 7.0}) {
			t.Fatalf("current weekdays = %v", got)
		}
	}
	fields := map[string]any{"name": "Pull", "position": 0, "exercises": []any{}, "weekdays": []int{3, 3}}
	if res := push(newUUID(), fields); res["code"] != "invalid" {
		t.Fatalf("create with duplicate days = %v, want invalid", res)
	}

	// Older apps still sync. Editing, moving and reordering keep the days, and
	// a routine they create is unscheduled.
	for _, proto := range []string{"1", "2", "3"} {
		e.proto = proto
		folder := newUUID()
		r := e.push(tok, []map[string]any{{"opId": newUUID(), "entity": "routineFolder", "id": folder, "kind": "upsert", "fields": map[string]any{"name": "Split", "position": 0}}})
		wantStatus(t, r, http.StatusOK, "")
		apply(id, map[string]any{"name": "Push A", "notes": "slow", "exercises": []any{}})
		apply(id, map[string]any{"folderId": folder})
		apply(id, map[string]any{"position": 3})
		want(id, 1.0, 4.0, 7.0)
		want(create(nil))
	}

	// Patches: change and clear, seen by an incremental pull.
	e.proto = strconv.Itoa(version.ProtocolVersion)
	for _, days := range [][]any{{2.0, 6.0}, {}} {
		cursor := e.pull(tok, "", 0).str("cursor")
		apply(id, map[string]any{"weekdays": days})
		rows := e.pull(tok, cursor, 0).body["routines"].([]any)
		if len(rows) != 1 {
			t.Fatalf("incremental pull = %v, want one routine", rows)
		}
		got, ok := rows[0].(map[string]any)["weekdays"].([]any)
		if !ok || !slices.Equal(got, days) {
			t.Fatalf("incremental weekdays = %v, want %v", got, days)
		}
	}
}

func TestFriendVisibilityReactionsAndUnfriend(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	riaID, _, riaTok := e.registerUser("ria")
	_, _, kaiTok := e.registerUser("kai")

	e.befriend(samTok, riaTok)
	e.befriend(riaTok, kaiTok)

	// Sam logs:
	// - one in-progress workout with 2 entries: entry1 has 1 completed + 1 planned set; entry2 has 1 planned set only
	// - one in-progress workout with 0 completed sets (arrives with entries: [])
	// - private routine, folder, bodyWeight, and public customExercise
	w1, e1, e2, s1Done, s1Plan, s2Plan := newUUID(), newUUID(), newUUID(), newUUID(), newUUID(), newUUID()
	wEmpty := newUUID()
	ceID, rtID, rfID, bwID := newUUID(), newUUID(), newUUID(), newUUID()
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "customExercise", "id": ceID, "kind": "upsert",
			"fields": map[string]any{"name": "Dip", "kind": "weightedBodyweight"}},
		{"opId": newUUID(), "entity": "routineFolder", "id": rfID, "kind": "upsert",
			"fields": map[string]any{"name": "Private", "position": 0}},
		{"opId": newUUID(), "entity": "routine", "id": rtID, "kind": "upsert",
			"fields": map[string]any{"name": "Secret", "position": 0, "exercises": []any{}}},
		{"opId": newUUID(), "entity": "bodyWeight", "id": bwID, "kind": "upsert",
			"fields": map[string]any{"measuredAt": "2026-12-15T07:00:00.000Z", "weightG": 80000}},
		{"opId": newUUID(), "entity": "workout", "id": w1, "kind": "upsert",
			"fields": map[string]any{"title": "Live Push", "startedAt": "2026-12-15T09:00:00.000Z"}},
		{"opId": newUUID(), "entity": "exerciseEntry", "id": e1, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "exerciseId": ceID, "position": 0}},
		{"opId": newUUID(), "entity": "set", "id": s1Done, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "entryId": e1, "position": 0, "reps": 10, "completedAt": "2026-12-15T09:05:00.000Z"}},
		{"opId": newUUID(), "entity": "set", "id": s1Plan, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "entryId": e1, "position": 1, "reps": 10}},
		{"opId": newUUID(), "entity": "exerciseEntry", "id": e2, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "exerciseId": ceID, "position": 1}},
		{"opId": newUUID(), "entity": "set", "id": s2Plan, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "entryId": e2, "position": 0, "reps": 8}},
		{"opId": newUUID(), "entity": "workout", "id": wEmpty, "kind": "upsert",
			"fields": map[string]any{"title": "Just Started", "startedAt": "2026-12-15T10:00:00.000Z"}},
	}), http.StatusOK, "")

	// Ria pulls and checks strict visibility rules.
	rp := e.pull(riaTok, "", 0)
	wantStatus(t, rp, http.StatusOK, "")
	if len(rp.body["routines"].([]any)) != 0 || len(rp.body["routineFolders"].([]any)) != 0 || len(rp.body["bodyWeights"].([]any)) != 0 {
		t.Fatalf("friend saw private entities: %s", rp.raw)
	}
	if len(rp.body["customExercises"].([]any)) != 1 {
		t.Fatalf("friend missing custom exercise: %v", rp.body["customExercises"])
	}
	workoutsByID := map[string]map[string]any{}
	for _, raw := range rp.body["workouts"].([]any) {
		wm := raw.(map[string]any)
		workoutsByID[wm["id"].(string)] = wm
	}
	if len(workoutsByID) != 2 {
		t.Fatalf("friend workouts = %d, want 2", len(workoutsByID))
	}
	// w1 has ONLY entry e1 with ONLY completed set s1Done (e2 dropped).
	w1Entries := workoutsByID[w1]["entries"].([]any)
	if len(w1Entries) != 1 || w1Entries[0].(map[string]any)["id"] != e1 {
		t.Fatalf("w1 entries for friend = %v", w1Entries)
	}
	w1Sets := w1Entries[0].(map[string]any)["sets"].([]any)
	if len(w1Sets) != 1 || w1Sets[0].(map[string]any)["id"] != s1Done {
		t.Fatalf("w1 sets for friend = %v", w1Sets)
	}
	// wEmpty arrives with entries: [].
	if len(workoutsByID[wEmpty]["entries"].([]any)) != 0 {
		t.Fatalf("wEmpty entries = %v", workoutsByID[wEmpty]["entries"])
	}

	// Ria reacts to Sam's completed set; Sam sees it, Kai (Ria's other friend) does NOT.
	reactID := syncsvc.SetReactionID(riaID, uuid.MustParse(s1Done)).String()
	reactPush := e.push(riaTok, []map[string]any{
		{"opId": newUUID(), "entity": "reaction", "id": reactID, "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "setId": s1Done}},
		// Reacting to planned set is invalid.
		{"opId": newUUID(), "entity": "reaction", "id": syncsvc.SetReactionID(riaID, uuid.MustParse(s1Plan)).String(), "kind": "upsert",
			"fields": map[string]any{"workoutId": w1, "setId": s1Plan}},
	})
	wantStatus(t, reactPush, http.StatusOK, "")
	rRes := reactPush.body["results"].([]any)
	if rRes[0].(map[string]any)["status"] != "applied" || rRes[1].(map[string]any)["code"] != "invalid" {
		t.Fatalf("reaction results = %v", rRes)
	}

	samPull := e.pull(samTok, "", 0)
	wantStatus(t, samPull, http.StatusOK, "")
	if len(samPull.body["reactions"].([]any)) != 1 {
		t.Fatalf("sam should see ria's reaction: %v", samPull.body["reactions"])
	}
	if samPull.body["reactions"].([]any)[0].(map[string]any)["targetOwnerId"] != samID.String() {
		t.Fatalf("missing targetOwnerId: %v", samPull.body["reactions"])
	}
	kaiPull := e.pull(kaiTok, "", 0)
	wantStatus(t, kaiPull, http.StatusOK, "")
	if len(kaiPull.body["reactions"].([]any)) != 0 {
		t.Fatalf("kai should NOT see ria's reaction on sam's workout: %v", kaiPull.body["reactions"])
	}

	// Sam unfriends Ria -> removes friendship, marks Ria's reaction removed=true.
	wantStatus(t, e.call("DELETE", "/v1/friends/"+riaID.String(), samTok, nil), http.StatusNoContent, "")
	wantStatus(t, e.call("DELETE", "/v1/friends/"+riaID.String(), samTok, nil), http.StatusNotFound, "not_friends")

	// Ria pulls from her previous cursor: Sam is gone from owners, and Ria's own reaction comes back with removed: true.
	riaAfter := e.pull(riaTok, rp.str("cursor"), 0)
	wantStatus(t, riaAfter, http.StatusOK, "")
	for _, ow := range riaAfter.body["owners"].([]any) {
		if ow.(map[string]any)["userId"] == samID.String() {
			t.Fatal("ex-friend still in owners after unfriend")
		}
	}
	foundRemoved := false
	for _, raw := range riaAfter.body["reactions"].([]any) {
		rm := raw.(map[string]any)
		if rm["id"] == reactID && rm["removed"] == true {
			foundRemoved = true
		}
	}
	if !foundRemoved {
		t.Fatalf("ria's reaction was not stamped removed:true on unfriend: %v", riaAfter.body["reactions"])
	}
}

func TestPullPaginationWholeRevFallbackAndReset(t *testing.T) {
	e := newSyncEnv(t)
	_, _, samTok := e.registerUser("sam")

	// Push 25 workouts in ONE SINGLE rev (exceeds WorkoutChunkSize = 20) to
	// exercise the Step 3 whole-rev fallback, plus 5 more in separate revs.
	batch := make([]map[string]any, 25)
	for i := range batch {
		batch[i] = map[string]any{
			"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": fmt.Sprintf("Bulk %d", i), "startedAt": "2026-12-15T09:00:00.000Z"},
		}
	}
	wantStatus(t, e.push(samTok, batch), http.StatusOK, "")
	for i := range 5 {
		wantStatus(t, e.push(samTok, []map[string]any{
			{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
				"fields": map[string]any{"title": fmt.Sprintf("Single %d", i), "startedAt": "2026-12-15T10:00:00.000Z"}},
		}), http.StatusOK, "")
	}

	// Page through with limit=10; must retrieve all 30 unique workouts across pages.
	seen := make(map[string]bool)
	cursor := ""
	pages := 0
	for {
		pages++
		if pages > 10 {
			t.Fatal("pagination did not terminate")
		}
		p := e.pull(samTok, cursor, 10)
		wantStatus(t, p, http.StatusOK, "")
		for _, raw := range p.body["workouts"].([]any) {
			id := raw.(map[string]any)["id"].(string)
			if seen[id] {
				t.Fatalf("duplicate workout %s across pages", id)
			}
			seen[id] = true
		}
		cursor = p.str("cursor")
		if p.body["hasMore"] == false {
			break
		}
	}
	if len(seen) != 30 {
		t.Fatalf("got %d workouts, want 30", len(seen))
	}

	// Unparseable cursor triggers reset: true.
	bad := e.pull(samTok, "not-base64!!!", 1000)
	wantStatus(t, bad, http.StatusOK, "")
	if bad.body["reset"] != true || len(bad.body["workouts"].([]any)) != 30 {
		t.Fatalf("bad cursor reset=%v count=%d", bad.body["reset"], len(bad.body["workouts"].([]any)))
	}

	// Cursor with rev > tip (simulated backup restore) triggers reset: true.
	var epoch string
	if err := e.pool.QueryRow(context.Background(), `SELECT epoch::text FROM server_meta WHERE id = 1`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	var samID string
	_ = e.pool.QueryRow(context.Background(), `SELECT id::text FROM users WHERE username = 'sam'`).Scan(&samID)
	futureJSON, _ := json.Marshal(map[string]any{"v": 1, "e": epoch, "o": map[string]int64{samID: 999999}})
	futureCur := base64.RawURLEncoding.EncodeToString(futureJSON)
	fut := e.pull(samTok, futureCur, 1000)
	wantStatus(t, fut, http.StatusOK, "")
	if fut.body["reset"] != true {
		t.Fatalf("future cursor did not trigger reset: %v", fut.body["reset"])
	}

	// Epoch mismatch triggers reset: true.
	if _, err := e.pool.Exec(context.Background(), `UPDATE server_meta SET epoch = gen_random_uuid() WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	ep := e.pull(samTok, cursor, 1000)
	wantStatus(t, ep, http.StatusOK, "")
	if ep.body["reset"] != true {
		t.Fatalf("epoch change did not trigger reset: %v", ep.body["reset"])
	}
}

func TestFriendInvitesConcurrencyAndErrors(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	_, _, riaTok := e.registerUser("ria")
	_, _, kaiTok := e.registerUser("kai")

	inv := e.call("POST", "/v1/invites", samTok, nil)
	wantStatus(t, inv, http.StatusCreated, "")
	tok := inv.str("token")
	if !strings.HasSuffix(inv.str("url"), "/i/"+tok) {
		t.Fatalf("unexpected invite url: %q", inv.str("url"))
	}

	// GET /i/{token} redirects to lite://invite without needing X-Lite-Protocol.
	redirReq := httptest.NewRequest(http.MethodGet, "/i/"+tok, nil)
	redirReq.Host = "lite.example.com"
	redirRec := httptest.NewRecorder()
	e.h.ServeHTTP(redirRec, redirReq)
	if redirRec.Code != http.StatusFound || !strings.HasPrefix(redirRec.Header().Get("Location"), "lite://invite?") {
		t.Fatalf("redirect = %d %q", redirRec.Code, redirRec.Header().Get("Location"))
	}

	// GET /v1/invites/{token} names the inviter before accepting.
	preview := e.call("GET", "/v1/invites/"+tok, riaTok, nil)
	wantStatus(t, preview, http.StatusOK, "")
	inviter, _ := preview.body["inviter"].(map[string]any)
	if inviter["userId"] != samID.String() || inviter["displayName"] != "sam" {
		t.Fatalf("preview inviter = %v", inviter)
	}
	wantStatus(t, e.call("GET", "/v1/invites/"+tok, "", nil), http.StatusUnauthorized, "")
	wantStatus(t, e.call("GET", "/v1/invites/"+strings.Repeat("A", 43), riaTok, nil), http.StatusNotFound, "invite_not_found")
	wantStatus(t, e.call("GET", "/v1/invites/short", riaTok, nil), http.StatusNotFound, "invite_not_found")

	// Self invite -> 400 self_invite; unknown -> 404 invite_not_found.
	wantStatus(t, e.call("POST", "/v1/invites/"+tok+"/accept", samTok, nil), http.StatusBadRequest, "self_invite")
	wantStatus(t, e.call("POST", "/v1/invites/"+strings.Repeat("A", 43)+"/accept", riaTok, nil), http.StatusNotFound, "invite_not_found")

	// Parallel retries from Ria must ALL answer 200 (READ COMMITTED retry path).
	const retries = 6
	var wg sync.WaitGroup
	start := make(chan struct{})
	codes := make([]int, retries)
	for i := range retries {
		wg.Go(func() {
			<-start
			codes[i] = e.call("POST", "/v1/invites/"+tok+"/accept", riaTok, nil).code
		})
	}
	close(start)
	wg.Wait()
	for i, c := range codes {
		if c != http.StatusOK {
			t.Fatalf("parallel retry %d got %d, want 200", i, c)
		}
	}

	// After use, Ria still sees the inviter; anyone else gets 410.
	wantStatus(t, e.call("GET", "/v1/invites/"+tok, riaTok, nil), http.StatusOK, "")
	wantStatus(t, e.call("GET", "/v1/invites/"+tok, kaiTok, nil), http.StatusGone, "invite_expired")

	// Kai trying to accept Ria's used invite -> 410 invite_expired.
	wantStatus(t, e.call("POST", "/v1/invites/"+tok+"/accept", kaiTok, nil), http.StatusGone, "invite_expired")

	// Sam makes another invite; Ria tries to accept -> 409 already_friends and invite stays unused for Kai!
	inv2 := e.call("POST", "/v1/invites", samTok, nil)
	wantStatus(t, inv2, http.StatusCreated, "")
	tok2 := inv2.str("token")
	wantStatus(t, e.call("POST", "/v1/invites/"+tok2+"/accept", riaTok, nil), http.StatusConflict, "already_friends")
	wantStatus(t, e.call("POST", "/v1/invites/"+tok2+"/accept", kaiTok, nil), http.StatusOK, "")

	// An expired invite answers 410 to GET as well.
	inv3 := e.call("POST", "/v1/invites", samTok, nil)
	wantStatus(t, inv3, http.StatusCreated, "")
	if _, err := e.pool.Exec(context.Background(), `UPDATE invites SET expires_at = '2020-01-01'`); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, e.call("GET", "/v1/invites/"+inv3.str("token"), kaiTok, nil), http.StatusGone, "invite_expired")
}

func TestLiveWebSocketIntegration(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	riaID, _, riaTok := e.registerUser("ria")
	samLogin2 := e.login("sam", "correct horse battery")
	wantStatus(t, samLogin2, http.StatusOK, "")
	samTok2 := token(samLogin2)

	wsURL := "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/v1/live"
	dial := func(proto, tok string) *websocket.Conn {
		t.Helper()
		hdr := http.Header{}
		if proto != "" {
			hdr.Set(ProtocolHeader, proto)
		}
		if tok != "" {
			hdr.Set("Authorization", "Bearer "+tok)
		}
		hdr.Set("Accept-Encoding", "gzip") // verify gzip middleware never breaks WS upgrade
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: hdr})
		if err != nil {
			t.Fatalf("dial ws (proto=%q): %v", proto, err)
		}
		return c
	}

	expectClose := func(c *websocket.Conn, want websocket.StatusCode) {
		t.Helper()
		defer func() { _ = c.CloseNow() }()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_, _, err := c.Read(ctx)
		if got := websocket.CloseStatus(err); got != want {
			t.Fatalf("close status = %d (err=%v), want %d", got, err, want)
		}
	}

	// Error close codes after upgrade.
	expectClose(dial("", samTok), 4400)
	expectClose(dial("99", samTok), 4400)
	expectClose(dial("0", samTok), 4426)
	expectClose(dial("1", ""), 4401)
	expectClose(dial("1", "bad-token"), 4401)

	// Connect Sam dev1, Sam dev2, and Ria.
	samC1 := dial("1", samTok)
	defer func() { _ = samC1.CloseNow() }()
	samC2 := dial("1", samTok2)
	defer func() { _ = samC2.CloseNow() }()
	riaC := dial("1", riaTok)
	defer func() { _ = riaC.CloseNow() }()

	readMsg := func(c *websocket.Conn) map[string]any {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("ws read: %v", err)
		}
		var m map[string]any
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}

	for _, c := range []*websocket.Conn{samC1, samC2, riaC} {
		m := readMsg(c)
		if m["t"] != "hello" || m["v"] != float64(version.ProtocolVersion) {
			t.Fatalf("hello = %v", m)
		}
	}

	// Accepting an invite notifies both Sam and Ria.
	e.befriend(samTok, riaTok)
	if m := readMsg(samC1); m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("samC1 invite nudge = %v", m)
	}
	if m := readMsg(samC2); m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("samC2 invite nudge = %v", m)
	}
	if m := readMsg(riaC); m["t"] != "changed" || m["owner"] != samID.String() {
		t.Fatalf("riaC invite nudge = %v", m)
	}

	// Push from Sam dev1 notifies Sam dev2 and Ria, NOT Sam dev1.
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": "Live Test", "startedAt": "2026-12-15T09:00:00.000Z"}},
	}), http.StatusOK, "")

	if m := readMsg(samC2); m["t"] != "changed" || m["owner"] != samID.String() {
		t.Fatalf("samC2 push nudge = %v", m)
	}
	if m := readMsg(riaC); m["t"] != "changed" || m["owner"] != samID.String() {
		t.Fatalf("riaC push nudge = %v", m)
	}

	// Unfriend notifies both; subsequent pushes do NOT reach Ria.
	wantStatus(t, e.call("DELETE", "/v1/friends/"+riaID.String(), samTok, nil), http.StatusNoContent, "")
	if m := readMsg(samC1); m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("samC1 unfriend nudge = %v", m)
	}
	if m := readMsg(samC2); m["t"] != "changed" || m["owner"] != riaID.String() {
		t.Fatalf("samC2 unfriend nudge = %v", m)
	}
	if m := readMsg(riaC); m["t"] != "changed" || m["owner"] != samID.String() {
		t.Fatalf("riaC unfriend nudge = %v", m)
	}

	// Revoking Sam's second device closes samC2 immediately with 4401.
	wantStatus(t, e.call("DELETE", "/v1/devices/"+samLogin2.str("deviceId"), samTok, nil), http.StatusNoContent, "")
	expectClose(samC2, 4401)

	// Wait past coalesce window, then Sam pushes again: Ria must NOT get a nudge.
	time.Sleep(150 * time.Millisecond)
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": "After Unfriend", "startedAt": "2026-12-15T11:00:00.000Z"}},
	}), http.StatusOK, "")

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	_, _, err := riaC.Read(ctx)
	cancel()
	if err == nil {
		t.Fatal("ria received push nudge after unfriend")
	}
}

func TestPurgeAppliedOpsAndMigrationBackfill(t *testing.T) {
	e := newSyncEnv(t)
	samID, _, samTok := e.registerUser("sam")
	oldOpID := newUUID()
	newOpID := newUUID()

	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": oldOpID, "entity": "workout", "id": newUUID(), "kind": "delete"},
		{"opId": newOpID, "entity": "workout", "id": newUUID(), "kind": "delete"},
	}), http.StatusOK, "")

	ctx := context.Background()
	if _, err := e.pool.Exec(ctx,
		`UPDATE applied_ops SET created_at = now() - interval '91 days' WHERE user_id = $1 AND op_id = $2`,
		samID, oldOpID); err != nil {
		t.Fatal(err)
	}
	n, err := e.sync.PurgeAppliedOps(ctx, syncsvc.AppliedOpsRetention)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("purged %d rows, want 1", n)
	}
	var remaining int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM applied_ops WHERE user_id = $1`, samID).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 1 {
		t.Fatalf("remaining = %d, want 1", remaining)
	}
}

func TestConcurrentPushesSerializeRev(t *testing.T) {
	e := newSyncEnv(t)
	_, _, samTok1 := e.registerUser("sam")
	samTok2 := token(e.login("sam", "correct horse battery"))

	const n = 10
	var wg sync.WaitGroup
	revs := make([]int64, n)
	start := make(chan struct{})
	for i := range n {
		tok := samTok1
		if i%2 == 1 {
			tok = samTok2
		}
		wg.Go(func() {
			<-start
			r := e.push(tok, []map[string]any{
				{"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
					"fields": map[string]any{"title": fmt.Sprintf("W%d", i), "startedAt": "2026-12-15T09:00:00.000Z"}},
			})
			wantStatus(t, r, http.StatusOK, "")
			revs[i] = int64(r.body["rev"].(float64))
		})
	}
	close(start)
	wg.Wait()

	seen := make(map[int64]bool, n)
	for _, rev := range revs {
		if rev < 2 || rev > int64(n+1) || seen[rev] {
			t.Fatalf("unexpected rev distribution: %v", revs)
		}
		seen[rev] = true
	}
}

func TestMigration0003BackfillsExistingUsers(t *testing.T) {
	url := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	pool, err := db.Open(ctx, url, log)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	ms, err := db.Migrations()
	if err != nil {
		t.Fatal(err)
	}
	// Apply 0001 and 0002 manually, insert a pre-existing user, then run full db.Migrate.
	for _, m := range ms {
		if m.Version > 2 {
			continue
		}
		if _, err := pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (version bigint PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, m.SQL); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)`, m.Version, m.Name, m.Checksum); err != nil {
			t.Fatal(err)
		}
	}
	uid := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx, `INSERT INTO users (id, username, password_hash) VALUES ($1, 'legacy', 'hash')`, uid); err != nil {
		t.Fatal(err)
	}

	if err := db.Migrate(ctx, pool, log); err != nil {
		t.Fatalf("migrate 0003 over existing user: %v", err)
	}
	var rev int64
	var displayName, unit string
	if err := pool.QueryRow(ctx, `SELECT rev FROM sync_state WHERE user_id = $1`, uid).Scan(&rev); err != nil || rev != 1 {
		t.Fatalf("sync_state rev = %d, err = %v", rev, err)
	}
	if err := pool.QueryRow(ctx, `SELECT display_name, weight_unit FROM profiles WHERE user_id = $1`, uid).Scan(&displayName, &unit); err != nil || displayName != "legacy" || unit != "kg" {
		t.Fatalf("profile = %q %q, err = %v", displayName, unit, err)
	}

	// Simulate registration from a rolled-back binary (raw INSERT INTO users only):
	// the DB trigger must bootstrap sync_state and profiles at rev 1.
	rollbackUID := uuid.Must(uuid.NewV7())
	if _, err := pool.Exec(ctx, `INSERT INTO users (id, username, password_hash) VALUES ($1, 'rollback_user', 'hash')`, rollbackUID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT rev FROM sync_state WHERE user_id = $1`, rollbackUID).Scan(&rev); err != nil || rev != 1 {
		t.Fatalf("trigger sync_state rev = %d, err = %v", rev, err)
	}
	if err := pool.QueryRow(ctx, `SELECT display_name, weight_unit FROM profiles WHERE user_id = $1`, rollbackUID).Scan(&displayName, &unit); err != nil || displayName != "rollback_user" || unit != "kg" {
		t.Fatalf("trigger profile = %q %q, err = %v", displayName, unit, err)
	}
}

func TestFriendWholeRevFallbackAndPrivateRev(t *testing.T) {
	e := newSyncEnv(t)
	_, _, samTok := e.registerUser("sam")
	_, _, riaTok := e.registerUser("ria")
	e.befriend(samTok, riaTok)

	// Sam pushes 22 workouts + 1 private routine in ONE single rev.
	ops := make([]map[string]any, 0, 23)
	for i := range 22 {
		ops = append(ops, map[string]any{
			"opId": newUUID(), "entity": "workout", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"title": fmt.Sprintf("FriendBulk %d", i), "startedAt": "2026-12-15T09:00:00.000Z"},
		})
	}
	ops = append(ops, map[string]any{
		"opId": newUUID(), "entity": "routine", "id": newUUID(), "kind": "upsert",
		"fields": map[string]any{"name": "Secret", "position": 0, "exercises": []any{}},
	})
	wantStatus(t, e.push(samTok, ops), http.StatusOK, "")

	// Ria pulls: whole-rev fallback must return all 22 workouts and ZERO routines.
	rp := e.pull(riaTok, "", 1000)
	wantStatus(t, rp, http.StatusOK, "")
	if len(rp.body["workouts"].([]any)) != 22 {
		t.Fatalf("friend got %d workouts, want 22", len(rp.body["workouts"].([]any)))
	}
	if len(rp.body["routines"].([]any)) != 0 {
		t.Fatalf("friend whole-rev fallback leaked routines: %v", rp.body["routines"])
	}
	cur := rp.str("cursor")

	// Sam makes a private-only change (bodyWeight): nothing Ria can see moves,
	// not even the counter in the cursor.
	wantStatus(t, e.push(samTok, []map[string]any{
		{"opId": newUUID(), "entity": "bodyWeight", "id": newUUID(), "kind": "upsert",
			"fields": map[string]any{"measuredAt": "2026-12-15T07:00:00.000Z", "weightG": 75000}},
	}), http.StatusOK, "")
	rp2 := e.pull(riaTok, cur, 1000)
	wantStatus(t, rp2, http.StatusOK, "")
	if len(rp2.body["bodyWeights"].([]any)) != 0 || rp2.body["hasMore"] != false {
		t.Fatalf("private change response = %s", rp2.raw)
	}
	if rp2.str("cursor") != cur {
		t.Fatal("a private change moved the friend's cursor")
	}
}

func TestLiveWebSocketVerifyBypassesAuthCache(t *testing.T) {
	e := newSyncEnv(t)
	_, devID, samTok := e.registerUser("sam")

	// Warm the auth cache with a normal HTTP call.
	wantStatus(t, e.call("GET", "/v1/me", samTok, nil), http.StatusOK, "")

	// Delete the device row directly in SQL so the token remains cached in memory,
	// simulating a race where initial Authenticate succeeds from cache right as the
	// device disappears. /v1/live's post-registration verify() calls AuthenticateFresh
	// and must close the socket with 4401.
	if _, err := e.pool.Exec(context.Background(), `DELETE FROM devices WHERE id = $1`, devID); err != nil {
		t.Fatal(err)
	}

	wsURL := "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/v1/live"
	hdr := http.Header{}
	hdr.Set(ProtocolHeader, "1")
	hdr.Set("Authorization", "Bearer "+samTok)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer func() { _ = c.CloseNow() }()

	_, _, err = c.Read(ctx)
	if got := websocket.CloseStatus(err); got != 4401 {
		t.Fatalf("close status = %d (err=%v), want 4401", got, err)
	}
}
