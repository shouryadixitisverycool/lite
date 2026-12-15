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
	"strings"
	"testing"

	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

type fakeDB struct{ err error }

func (f fakeDB) Ping(context.Context) error { return f.err }

func newTestAPI(t *testing.T, db Pinger) (*API, *bytes.Buffer) {
	t.Helper()
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	return New(log, db), &buf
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
		name     string
		db       error
		draining bool
		want     int
	}{
		{"ok", nil, false, http.StatusOK},
		{"db down", errors.New("connection refused"), false, http.StatusServiceUnavailable},
		{"draining", nil, true, http.StatusServiceUnavailable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a, _ := newTestAPI(t, fakeDB{err: tt.db})
			if tt.draining {
				a.SetDraining()
			}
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
