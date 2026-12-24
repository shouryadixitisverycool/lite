// Package httpapi is the public HTTP API: routes, handlers and middleware.
package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/netip"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/live"
	"github.com/shouryadixitisverycool/lite/server/internal/push"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

// Pinger checks that the database answers. *pgxpool.Pool satisfies it.
type Pinger interface {
	Ping(ctx context.Context) error
}

// Options are the optional parts of the API.
type Options struct {
	// Accounts enables the account and device routes. Tests of the health
	// endpoints leave it nil.
	Accounts *accounts.Service
	// Sync enables the sync push/pull and social routes.
	Sync *syncsvc.Service
	// Live enables the /v1/live WebSocket hub.
	Live *live.Hub
	// Push enables the /v1/push routes.
	Push *push.Service
	// TrustedProxies are the peers whose X-Forwarded-For is believed. See
	// config.
	TrustedProxies []netip.Prefix
	// PublicURL overrides the origin (scheme + host) used in invite URLs and
	// deep links. Empty derives the origin from the request.
	PublicURL string
	// Now is the clock for rate limits. Defaults to time.Now.
	Now func() time.Time
	// MinProtocolVersion and MaxProtocolVersion override version constants in
	// tests. Zero values use version.MinProtocolVersion and version.ProtocolVersion.
	MinProtocolVersion int
	MaxProtocolVersion int
}

// API holds the dependencies of the public handlers.
type API struct {
	log            *slog.Logger
	db             Pinger
	accounts       *accounts.Service
	sync           *syncsvc.Service
	live           *live.Hub
	push           *push.Service
	trustedProxies []netip.Prefix
	publicURL      string
	limits         limits
	minProto       int
	maxProto       int
}

// New returns the API. Call Handler for the http.Handler to serve.
func New(log *slog.Logger, db Pinger, opts Options) *API {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	minP := opts.MinProtocolVersion
	if minP <= 0 {
		minP = version.MinProtocolVersion
	}
	maxP := opts.MaxProtocolVersion
	if maxP <= 0 {
		maxP = version.ProtocolVersion
	}
	return &API{
		log:            log,
		db:             db,
		accounts:       opts.Accounts,
		sync:           opts.Sync,
		live:           opts.Live,
		push:           opts.Push,
		trustedProxies: opts.TrustedProxies,
		publicURL:      opts.PublicURL,
		limits:         newLimits(opts.Now),
		minProto:       minP,
		maxProto:       maxP,
	}
}

// Handler returns the router wrapped in middleware. Order, outermost first:
// request ID, access log + panic recovery, gzip (>= 1 KiB), protocol header
// check, then the route.
func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", a.healthz)
	mux.HandleFunc("GET /readyz", a.readyz)
	mux.HandleFunc("GET /v1/meta", a.meta)
	if a.accounts != nil {
		a.accountRoutes(mux)
	}
	if a.sync != nil && a.accounts != nil {
		a.syncRoutes(mux)
	}
	if a.live != nil && a.accounts != nil {
		mux.HandleFunc("GET /v1/live", a.liveSocket)
	}
	if a.push != nil && a.accounts != nil {
		a.pushRoutes(mux)
	}
	return withRequestID(withAccessLog(a.log, withGzip(withProtocol(a.minProto, a.maxProto, withPrivateJoin(mux)))))
}

// healthz reports that the process is up and serving. It never touches the
// database, so a database outage doesn't get the container restarted.
func (a *API) healthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// readyz reports whether the server can do useful work right now.
func (a *API) readyz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := a.db.Ping(ctx); err != nil {
		a.log.Warn("readiness check failed", "request_id", RequestID(r.Context()), "err", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "database unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// meta tells clients which build is running and which protocol versions it
// accepts. Apps compare their own protocol version against the range and ask
// the user to update when they fall below minProtocolVersion.
func (a *API) meta(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, version.Get())
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v) // the client went away; nothing to do
}

// writeError writes the error format every endpoint uses:
// {"error":"<code>","message":"<human text>"}. Clients switch on the code and
// may show the message.
func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]string{"error": code, "message": msg})
}
