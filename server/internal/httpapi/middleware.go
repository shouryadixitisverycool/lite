package httpapi

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"
)

// RequestIDHeader carries the request ID in both directions.
const RequestIDHeader = "X-Request-ID"

// ProtocolHeader carries the client's sync protocol version on /v1/* requests.
const ProtocolHeader = "X-Lite-Protocol"

const gzipMinBytes = 1024

type ctxKey struct{}

// RequestID returns the ID that the RequestID middleware stored in ctx.
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(ctxKey{}).(string)
	return id
}

// withRequestID reuses a well-formed incoming X-Request-ID (so a reverse
// proxy's ID shows up in our logs) or makes a new one, then echoes it back.
func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(RequestIDHeader)
		if !validID(id) {
			id = newID()
		}
		w.Header().Set(RequestIDHeader, id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, id)))
	})
}

// validID accepts up to 64 characters of [A-Za-z0-9._-]. Anything else could
// be used to inject junk into logs, so it gets replaced.
func validID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for i := range len(id) {
		c := id[i]
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.'
		if !ok {
			return false
		}
	}
	return true
}

func newID() string {
	var b [12]byte
	_, _ = rand.Read(b[:]) // crypto/rand.Read never returns an error
	return hex.EncodeToString(b[:])
}

// statusRecorder captures the status code and body size for the access log.
type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int64
}

func (s *statusRecorder) WriteHeader(code int) {
	// 1xx responses other than 101 are informational and followed by the
	// real status, so don't record them.
	if s.status == 0 && (code >= 200 || code == http.StatusSwitchingProtocols) {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(b)
	s.bytes += int64(n)
	return n, err
}

// Unwrap lets http.ResponseController reach Flush, Hijack and deadlines on
// the underlying writer (needed later for WebSockets).
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// withAccessLog logs one line per request. It also recovers panics, because
// it is the layer that knows whether a response has started.
func withAccessLog(log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w}

		defer func() {
			if p := recover(); p != nil {
				if p == http.ErrAbortHandler { //nolint:errorlint // sentinel compared by identity, as net/http does
					panic(p) // net/http's own signal to abort quietly
				}
				log.Error("panic serving request",
					"request_id", RequestID(r.Context()),
					"method", r.Method,
					"path", logPath(r),
					"panic", p,
					"stack", string(debug.Stack()))
				if rec.status == 0 {
					writeError(rec, http.StatusInternalServerError, "internal", "Internal server error.")
				} else {
					// Headers are already out; the best we can do is cut the
					// connection so the client sees a broken response.
					panic(http.ErrAbortHandler)
				}
			}
			status := rec.status
			if status == 0 {
				status = http.StatusOK
			}
			level := slog.LevelInfo
			switch {
			case status >= 500:
				level = slog.LevelError
			case isProbe(r.URL.Path) && status < 400:
				// Docker and orchestrators poll these every few seconds.
				level = slog.LevelDebug
			}
			log.LogAttrs(r.Context(), level, "request",
				slog.String("request_id", RequestID(r.Context())),
				slog.String("method", r.Method),
				slog.String("path", logPath(r)),
				slog.Int("status", status),
				slog.Int64("bytes", rec.bytes),
				slog.Float64("duration_ms", float64(time.Since(start).Microseconds())/1000),
				slog.String("remote", r.RemoteAddr),
			)
		}()

		next.ServeHTTP(rec, r)
	})
}

// Path patterns whose tail carries a one-time secret (a sign-up code or a
// friend invite token). Each matches anywhere in the path and in any case, so
// mistyped links (//join/, /I/, /v1/Invites/) that end in a 404 or a redirect
// don't log the secret either.
var (
	joinSecret   = regexp.MustCompile(`(?is)/join/.+`)
	inviteAccept = regexp.MustCompile(`(?is)/invites/.+/accept/?$`)
	inviteSecret = regexp.MustCompile(`(?is)/invites/.+`)
	shortInvite  = regexp.MustCompile(`(?is)/i/.+`)
)

// logPath is the request path for logs. Log this, never r.URL.Path.
func logPath(r *http.Request) string {
	p := joinSecret.ReplaceAllLiteralString(r.URL.Path, "/join/REDACTED")
	if inviteAccept.MatchString(p) {
		p = inviteAccept.ReplaceAllLiteralString(p, "/invites/REDACTED/accept")
	} else {
		p = inviteSecret.ReplaceAllLiteralString(p, "/invites/REDACTED")
	}
	return shortInvite.ReplaceAllLiteralString(p, "/i/REDACTED")
}

func isProbe(path string) bool { return path == "/healthz" || path == "/readyz" }

type protoCheck int

const (
	protoOK protoCheck = iota
	protoTooOld
	protoTooNew
)

func checkProtocol(header string, minVer, maxVer int) protoCheck {
	h := strings.TrimSpace(header)
	if h == "" {
		return protoTooNew
	}
	v, err := strconv.Atoi(h)
	if err != nil {
		return protoTooNew
	}
	if v < minVer {
		return protoTooOld
	}
	if v > maxVer {
		return protoTooNew
	}
	return protoOK
}

// withProtocol enforces X-Lite-Protocol on every /v1/* route except /v1/meta
// (which reports the supported range) and /v1/live (which upgrades first and
// closes with a custom WebSocket code so React Native can read it).
func withProtocol(minVer, maxVer int, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if strings.HasPrefix(p, "/v1/") && p != "/v1/meta" && p != "/v1/live" {
			switch checkProtocol(r.Header.Get(ProtocolHeader), minVer, maxVer) {
			case protoTooOld:
				writeJSON(w, http.StatusUpgradeRequired, map[string]any{
					"error":              "protocol_too_old",
					"message":            "Update lite to keep syncing.",
					"minProtocolVersion": minVer,
				})
				return
			case protoTooNew:
				writeJSON(w, http.StatusBadRequest, map[string]any{
					"error":           "protocol_too_new",
					"message":         "Your lite server is older than this app.",
					"protocolVersion": maxVer,
				})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// gzipPool hands out writers at gzip.BestSpeed. On a 258 KB first-sync page
// level 1 takes 40% of the CPU time of the default level for output 11%
// larger (49 KB vs 44 KB). Sync responses are JSON that compresses well at any
// level, and the self-hosting box is usually a Raspberry Pi, so CPU is the
// scarcer resource.
var gzipPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed) // error only for invalid levels
		return w
	},
}

func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		enc, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(enc), "gzip") {
			continue
		}
		rejected := false
		for _, param := range strings.Split(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(param), "=")
			if ok && strings.EqualFold(strings.TrimSpace(k), "q") {
				if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && q <= 0 {
					rejected = true
				}
			}
		}
		if !rejected {
			return true
		}
	}
	return false
}

// withGzip compresses responses of at least 1 KiB when the client sends
// Accept-Encoding: gzip. WebSocket upgrades are never wrapped.
func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/live" ||
			strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
			r.Method == http.MethodHead ||
			!acceptsGzip(r.Header.Get("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		w.Header().Add("Vary", "Accept-Encoding")
		gw := &gzipResponseWriter{ResponseWriter: w}
		panicked := true
		defer func() {
			if panicked {
				gw.abort()
				return
			}
			gw.finish()
		}()
		next.ServeHTTP(gw, r)
		panicked = false
	})
}

type gzipResponseWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
	decided     bool
	compressing bool
	gz          *gzip.Writer
	buf         []byte
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter { return g.ResponseWriter }

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	// Pass through 1xx informational headers immediately.
	if code >= 100 && code < 200 && code != http.StatusSwitchingProtocols {
		g.ResponseWriter.WriteHeader(code)
		return
	}
	g.status = code
	g.wroteHeader = true
	if code == http.StatusNoContent || code == http.StatusNotModified || code == http.StatusSwitchingProtocols || g.Header().Get("Content-Encoding") != "" {
		g.decided = true
		g.compressing = false
		g.ResponseWriter.WriteHeader(code)
	}
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.decided {
		if g.compressing {
			return g.gz.Write(p)
		}
		return g.ResponseWriter.Write(p)
	}
	g.buf = append(g.buf, p...)
	if len(g.buf) < gzipMinBytes {
		return len(p), nil
	}
	if err := g.startGzip(); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (g *gzipResponseWriter) startGzip() error {
	g.decided = true
	g.compressing = true
	hdr := g.Header()
	hdr.Del("Content-Length")
	hdr.Set("Content-Encoding", "gzip")
	if hdr.Get("Content-Type") == "" {
		hdr.Set("Content-Type", http.DetectContentType(g.buf))
	}
	g.ResponseWriter.WriteHeader(g.status)
	gz := gzipPool.Get().(*gzip.Writer)
	gz.Reset(g.ResponseWriter)
	g.gz = gz
	_, err := g.gz.Write(g.buf)
	g.buf = nil
	return err
}

func (g *gzipResponseWriter) finish() {
	if g.compressing {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipPool.Put(g.gz)
		g.gz = nil
		return
	}
	if !g.decided && g.wroteHeader {
		g.decided = true
		g.ResponseWriter.WriteHeader(g.status)
		if len(g.buf) > 0 {
			_, _ = g.ResponseWriter.Write(g.buf)
			g.buf = nil
		}
	}
}

func (g *gzipResponseWriter) abort() {
	if g.gz != nil {
		g.gz.Reset(io.Discard)
		gzipPool.Put(g.gz)
		g.gz = nil
	}
	g.buf = nil
}
