package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

type fakeDB struct{ err error }

func (f fakeDB) Ping(context.Context) error { return f.err }

func newTestAPI(t *testing.T, db Pinger) (*API, *bytes.Buffer) {
	t.Helper()
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	return New(log, db, Options{}), &buf
}

func do(t *testing.T, h http.Handler, method, path string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHealthz(t *testing.T) {
	// A failing DB must not affect liveness.
	a, _ := newTestAPI(t, fakeDB{err: errors.New("down")})
	rec := do(t, a.Handler(), "GET", "/healthz", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content-type %q", ct)
	}
}

func TestReadyz(t *testing.T) {
	tests := []struct {
		name string
		db   error
		want int
	}{
		{"ok", nil, http.StatusOK},
		{"db down", errors.New("connection refused"), http.StatusServiceUnavailable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a, _ := newTestAPI(t, fakeDB{err: tt.db})
			rec := do(t, a.Handler(), "GET", "/readyz", nil)
			if rec.Code != tt.want {
				t.Fatalf("status %d, want %d", rec.Code, tt.want)
			}
			if strings.Contains(rec.Body.String(), "connection refused") {
				t.Fatal("readyz leaks the database error to clients")
			}
		})
	}
}

func TestMeta(t *testing.T) {
	a, _ := newTestAPI(t, fakeDB{})
	rec := do(t, a.Handler(), "GET", "/v1/meta", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"version", "commit", "protocolVersion", "minProtocolVersion"} {
		if _, ok := got[k]; !ok {
			t.Errorf("missing key %q in %s", k, rec.Body)
		}
	}
	if got["protocolVersion"] != float64(version.ProtocolVersion) {
		t.Errorf("protocolVersion = %v", got["protocolVersion"])
	}
	if version.MinProtocolVersion > version.ProtocolVersion {
		t.Error("MinProtocolVersion is above ProtocolVersion")
	}
}

func TestRouting(t *testing.T) {
	a, _ := newTestAPI(t, fakeDB{})
	h := a.Handler()
	if rec := do(t, h, "GET", "/nope", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown path: status %d, want 404", rec.Code)
	}
	if rec := do(t, h, "POST", "/healthz", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /healthz: status %d, want 405", rec.Code)
	}
	if rec := do(t, h, "GET", "/debug/pprof/", nil); rec.Code != http.StatusNotFound {
		t.Errorf("pprof reachable on public handler: status %d", rec.Code)
	}
}

func TestRequestID(t *testing.T) {
	a, logs := newTestAPI(t, fakeDB{})
	h := a.Handler()

	rec := do(t, h, "GET", "/healthz", nil)
	gen := rec.Header().Get(RequestIDHeader)
	if len(gen) != 24 {
		t.Fatalf("generated id %q, want 24 hex chars", gen)
	}
	if !strings.Contains(logs.String(), gen) {
		t.Fatalf("access log lacks request id: %s", logs)
	}

	rec = do(t, h, "GET", "/healthz", map[string]string{RequestIDHeader: "proxy-abc.123"})
	if got := rec.Header().Get(RequestIDHeader); got != "proxy-abc.123" {
		t.Fatalf("valid incoming id not reused: %q", got)
	}

	for _, bad := range []string{"has space", "new\nline", strings.Repeat("a", 65), `"quoted"`} {
		rec = do(t, h, "GET", "/healthz", map[string]string{RequestIDHeader: bad})
		if got := rec.Header().Get(RequestIDHeader); got == bad || len(got) != 24 {
			t.Fatalf("bad incoming id %q not replaced, got %q", bad, got)
		}
	}
}

func TestAccessLog(t *testing.T) {
	a, logs := newTestAPI(t, fakeDB{})
	do(t, a.Handler(), "GET", "/v1/meta", nil)
	var line map[string]any
	if err := json.Unmarshal(logs.Bytes(), &line); err != nil {
		t.Fatalf("log is not one JSON line: %v\n%s", err, logs)
	}
	if line["msg"] != "request" || line["method"] != "GET" || line["path"] != "/v1/meta" || line["status"] != float64(200) {
		t.Fatalf("unexpected access log: %v", line)
	}
	if b, _ := line["bytes"].(float64); b <= 0 {
		t.Fatalf("bytes not recorded: %v", line)
	}
}

func TestProbesLogAtDebug(t *testing.T) {
	a, logs := newTestAPI(t, fakeDB{})
	do(t, a.Handler(), "GET", "/healthz", nil)
	if !strings.Contains(logs.String(), `"level":"DEBUG"`) {
		t.Fatalf("probe not logged at debug: %s", logs)
	}
}

func TestPanicRecovery(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))

	t.Run("before write", func(t *testing.T) {
		buf.Reset()
		h := withRequestID(withAccessLog(log, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			panic("boom")
		})))
		rec := do(t, h, "GET", "/x", nil)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status %d, want 500", rec.Code)
		}
		if strings.Contains(rec.Body.String(), "boom") {
			t.Fatal("panic value leaked to client")
		}
		if !strings.Contains(buf.String(), "panic serving request") || !strings.Contains(buf.String(), `"status":500`) {
			t.Fatalf("panic or access log missing: %s", buf.String())
		}
	})

	t.Run("after write aborts", func(t *testing.T) {
		h := withAccessLog(log, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, "partial")
			panic("boom")
		}))
		defer func() {
			if p := recover(); p != http.ErrAbortHandler { //nolint:errorlint // identity check, as net/http does
				t.Fatalf("want ErrAbortHandler, got %v", p)
			}
		}()
		do(t, h, "GET", "/x", nil)
	})
}

const testFriendToken = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"

var friendTokenLeak = regexp.MustCompile(`(?i)AbCdEfGh|6789-_Ab`)

func newInviteRouteAPI(t *testing.T) (*API, http.Handler, func() string) {
	t.Helper()
	a, logs := newTestAPI(t, fakeDB{})
	a.accounts = &accounts.Service{}
	a.sync = &syncsvc.Service{}
	return a, a.Handler(), logs.String
}

func assertTokenStaysOutOfPanicAndErrorLogs(t *testing.T, method, path, wantRedacted string) {
	t.Helper()

	a, buf := newTestAPI(t, fakeDB{})
	boom := withAccessLog(a.log, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	do(t, boom, method, path, nil)
	if out := buf.String(); friendTokenLeak.MatchString(out) || !strings.Contains(out, "panic serving request") || !strings.Contains(out, wantRedacted) {
		t.Fatalf("panic log: %s", out)
	}

	a, buf = newTestAPI(t, fakeDB{})
	req := httptest.NewRequest(method, path, nil)
	a.fail(httptest.NewRecorder(), req, errors.New("db down"))
	if out := buf.String(); friendTokenLeak.MatchString(out) || !strings.Contains(out, "request failed") || !strings.Contains(out, wantRedacted) {
		t.Fatalf("error log: %s", out)
	}
}

func TestInviteRedirectTokenStaysOutOfLogs(t *testing.T) {
	_, h, logs := newInviteRouteAPI(t)
	if rec := do(t, h, "GET", "/i/"+testFriendToken, nil); rec.Code != http.StatusFound {
		t.Fatalf("GET /i/{token}: status %d, want 302", rec.Code)
	}
	for _, method := range []string{"GET", "HEAD", "POST"} {
		for _, path := range []string{
			"/i/" + testFriendToken,
			"/i/" + testFriendToken + "/",
			"/i/" + testFriendToken + "/x",
			"//i/" + testFriendToken,
			"/I/" + testFriendToken,
			"/v1/i/" + testFriendToken,
			"/i%2F" + testFriendToken,
			"/i/%0A" + testFriendToken,
			"/i/./" + testFriendToken,
			"/i//" + testFriendToken,
		} {
			do(t, h, method, path, nil)
		}
	}
	if out := logs(); friendTokenLeak.MatchString(out) || !strings.Contains(out, "/i/REDACTED") {
		t.Fatalf("access log: %s", out)
	}
	assertTokenStaysOutOfPanicAndErrorLogs(t, "GET", "/i/"+testFriendToken, "/i/REDACTED")
}

func TestGetInviteTokenStaysOutOfLogs(t *testing.T) {
	_, h, logs := newInviteRouteAPI(t)
	proto := map[string]string{ProtocolHeader: strconv.Itoa(version.ProtocolVersion)}
	for _, method := range []string{"GET", "HEAD", "POST"} {
		for _, path := range []string{
			"/v1/invites/" + testFriendToken,
			"/v1/invites/" + testFriendToken + "/",
			"/v1/invites/" + testFriendToken + "/x",
			"//v1/invites/" + testFriendToken,
			"/v1/Invites/" + testFriendToken,
			"/invites/" + testFriendToken,
			"/v1/invites%2F" + testFriendToken,
			"/v1/invites/%0A" + testFriendToken,
			"/v1/invites/./" + testFriendToken,
			"/v1/invites//" + testFriendToken,
		} {
			do(t, h, method, path, proto)
		}
	}
	if out := logs(); friendTokenLeak.MatchString(out) || !strings.Contains(out, "/v1/invites/REDACTED") {
		t.Fatalf("access log: %s", out)
	}
	assertTokenStaysOutOfPanicAndErrorLogs(t, "GET", "/v1/invites/"+testFriendToken, "/v1/invites/REDACTED")
}

func TestAcceptInviteTokenStaysOutOfLogs(t *testing.T) {
	_, h, logs := newInviteRouteAPI(t)
	proto := map[string]string{ProtocolHeader: strconv.Itoa(version.ProtocolVersion)}
	for _, method := range []string{"POST", "GET", "HEAD"} {
		for _, path := range []string{
			"/v1/invites/" + testFriendToken + "/accept",
			"/v1/invites/" + testFriendToken + "/accept/",
			"/v1/invites/" + testFriendToken + "/Accept",
			"/v1/invites/" + testFriendToken + "/accept/x",
			"//v1/invites/" + testFriendToken + "/accept",
			"/v1/Invites/" + testFriendToken + "/accept",
			"/invites/" + testFriendToken + "/accept",
			"/v1/invites%2F" + testFriendToken + "/accept",
			"/v1/invites/%0A" + testFriendToken + "/accept",
			"/v1/invites/./" + testFriendToken + "/accept",
			"/v1/invites//" + testFriendToken + "/accept",
		} {
			do(t, h, method, path, proto)
		}
	}
	if out := logs(); friendTokenLeak.MatchString(out) || !strings.Contains(out, "/v1/invites/REDACTED/accept") {
		t.Fatalf("access log: %s", out)
	}
	assertTokenStaysOutOfPanicAndErrorLogs(t, "POST", "/v1/invites/"+testFriendToken+"/accept", "/v1/invites/REDACTED/accept")
}

func TestNonSecretInvitePathsStayInLogs(t *testing.T) {
	_, h, logs := newInviteRouteAPI(t)
	proto := map[string]string{ProtocolHeader: strconv.Itoa(version.ProtocolVersion)}
	do(t, h, "POST", "/v1/invites", proto)
	do(t, h, "POST", "/v1/server-invites", proto)
	out := logs()
	if !strings.Contains(out, `"path":"/v1/invites"`) || !strings.Contains(out, `"path":"/v1/server-invites"`) {
		t.Fatalf("non-secret invite paths altered: %s", out)
	}
}
