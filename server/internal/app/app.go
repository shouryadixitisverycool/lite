// Package app wires config, database and HTTP listeners into a running server.
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/admin"
	"github.com/shouryadixitisverycool/lite/server/internal/config"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/httpapi"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

// StartupTimeout bounds how long Run waits for the database to accept
// connections, so a misconfigured URL fails instead of hanging forever.
// Migrations are not limited by it: killing a slow migration partway would
// roll it back and the restart would fail the same way.
const StartupTimeout = 60 * time.Second

// Hooks lets tests observe the server. All fields are optional.
type Hooks struct {
	// Listening is called once both listeners are bound. admin is nil when
	// the admin listener is disabled.
	Listening func(public, admin net.Addr)
}

// Run starts the server and blocks until ctx is cancelled (on SIGTERM or
// SIGINT in production), then shuts down gracefully.
func Run(ctx context.Context, cfg config.Config, log *slog.Logger, hooks Hooks) error {
	info := version.Get()
	log.Info("starting lite-server", "version", info.Version, "commit", info.Commit, "protocol", info.ProtocolVersion)

	openCtx, cancel := context.WithTimeout(ctx, StartupTimeout)
	pool, err := db.Open(openCtx, cfg.DatabaseURL, log)
	cancel()
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, log); err != nil {
		return err
	}

	acc, err := accounts.New(ctx, pool)
	if err != nil {
		return err
	}
	api := httpapi.New(log, pool, httpapi.Options{Accounts: acc, TrustedProxies: cfg.TrustedProxies})
	errLog := slog.NewLogLogger(log.Handler(), slog.LevelWarn)

	public := &http.Server{
		Handler:           api.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		// Hijacking a connection (WebSockets) clears both deadlines, so these
		// don't cut off a socket. A handler that streams or reads a large body
		// without hijacking (SSE, uploads) must move its own deadlines with
		// http.ResponseController. Don't raise these server-wide.
		WriteTimeout:   30 * time.Second,
		IdleTimeout:    120 * time.Second,
		MaxHeaderBytes: 64 << 10,
		ErrorLog:       errLog,
	}
	var lc net.ListenConfig
	publicLn, err := lc.Listen(ctx, "tcp", cfg.HTTPAddr)
	if err != nil {
		return fmt.Errorf("listen on LITE_HTTP_ADDR %s: %w", cfg.HTTPAddr, err)
	}

	var adminSrv *http.Server
	var adminLn net.Listener
	if cfg.AdminAddr != "" {
		adminSrv = &http.Server{
			Handler:           admin.Handler(),
			ReadHeaderTimeout: 5 * time.Second,
			// Above pprof's longest default capture (profile?seconds=30) with room to spare.
			WriteTimeout: 2 * time.Minute,
			ErrorLog:     errLog,
		}
		adminLn, err = lc.Listen(ctx, "tcp", cfg.AdminAddr)
		if err != nil {
			_ = publicLn.Close()
			return fmt.Errorf("listen on LITE_ADMIN_ADDR %s: %w", cfg.AdminAddr, err)
		}
	}

	var adminAddr net.Addr
	if adminLn != nil {
		adminAddr = adminLn.Addr()
		log.Warn("pprof admin listener enabled; keep this port off the internet", "addr", adminAddr.String())
	}
	log.Info("listening", "addr", publicLn.Addr().String())
	if hooks.Listening != nil {
		hooks.Listening(publicLn.Addr(), adminAddr)
	}

	serveErr := make(chan error, 2)
	go func() { serveErr <- serve(public, publicLn) }()
	if adminSrv != nil {
		go func() { serveErr <- serve(adminSrv, adminLn) }()
	}

	var errs []error
	select {
	case <-ctx.Done():
	case err := <-serveErr:
		// A listener died on its own. Stop the other one and report why.
		errs = append(errs, err)
	}

	log.Info("shutting down", "timeout", cfg.ShutdownTimeout.String())
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cfg.ShutdownTimeout)
	defer cancel()
	servers := map[string]*http.Server{"public": public}
	if adminSrv != nil {
		servers["admin"] = adminSrv
	}
	// Both listeners drain at the same time against one deadline. Whatever
	// hasn't finished by then is closed hard, which cancels its request
	// context. Handlers must use r.Context() for queries, or pool.Close()
	// below waits for them.
	shutdownErrs := make(chan error, len(servers))
	for name, srv := range servers {
		go func() {
			err := srv.Shutdown(sctx)
			if err != nil {
				_ = srv.Close()
				err = fmt.Errorf("%s listener: %w", name, err)
			}
			shutdownErrs <- err
		}()
	}
	for range servers {
		if err := <-shutdownErrs; err != nil {
			errs = append(errs, err)
		}
	}
	if err := errors.Join(errs...); err != nil {
		return err
	}
	log.Info("stopped")
	return nil
}

// serve returns nil after Shutdown and the listener error otherwise.
func serve(srv *http.Server, ln net.Listener) error {
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
