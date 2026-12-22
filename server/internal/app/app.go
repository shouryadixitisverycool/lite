// Package app wires config, database and HTTP listeners into a running server.
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/admin"
	"github.com/shouryadixitisverycool/lite/server/internal/config"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/httpapi"
	"github.com/shouryadixitisverycool/lite/server/internal/live"
	"github.com/shouryadixitisverycool/lite/server/internal/push"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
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
	hub := live.New(log, live.Options{PingInterval: cfg.LivePingInterval})
	if err := hub.LoadFriends(ctx, pool); err != nil {
		return fmt.Errorf("load friendships: %w", err)
	}
	pushService := newPush(pool, cfg.FirebaseDir, log)
	syncOpts := syncsvc.Options{Notifier: hub}
	if pushService.Enabled() {
		syncOpts.Activity = pushService
	}
	syncService := syncsvc.New(pool, syncOpts)

	api := httpapi.New(log, pool, httpapi.Options{
		Accounts:       acc,
		Sync:           syncService,
		Live:           hub,
		Push:           pushService,
		TrustedProxies: cfg.TrustedProxies,
		PublicURL:      cfg.PublicURL,
	})
	errLog := slog.NewLogLogger(log.Handler(), slog.LevelWarn)

	purgeCtx, stopPurge := context.WithCancel(ctx)
	var bgWG sync.WaitGroup
	bgWG.Go(func() {
		runAppliedOpsPurge(purgeCtx, syncService, log)
	})
	// Outlives the listeners, so alerts from the last requests get saved.
	pushCtx, stopPush := context.WithCancel(context.WithoutCancel(ctx))
	bgWG.Go(func() { pushService.Run(pushCtx) })
	defer func() {
		stopPurge()
		stopPush()
		bgWG.Wait()
	}()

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
	stopPurge()
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cfg.ShutdownTimeout)
	defer cancel()
	servers := map[string]*http.Server{"public": public}
	if adminSrv != nil {
		servers["admin"] = adminSrv
	}
	// Drain listeners and live WebSockets in parallel against one deadline.
	// http.Server.Shutdown does not wait for hijacked WebSocket connections.
	var hubWG sync.WaitGroup
	hubWG.Go(func() { hub.Shutdown(sctx) })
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
	hubWG.Wait()
	if err := errors.Join(errs...); err != nil {
		return err
	}
	log.Info("stopped")
	return nil
}

// newPush sets up push notifications and logs once whether they're on. They're
// an extra, so a broken setup turns them off instead of stopping the server.
func newPush(pool *pgxpool.Pool, dir string, log *slog.Logger) *push.Service {
	fcm, err := push.LoadFCM(dir)
	switch {
	case err != nil:
		log.Error("push notifications are off: bad Firebase setup", "dir", dir, "err", err)
	case fcm == nil:
		log.Info("push notifications are off: no Firebase files, see docs/push-notifications.md")
	default:
		log.Info("push notifications are on", "firebase_project", fcm.ClientConfig().ProjectID)
		return push.New(pool, log, push.Options{Sender: fcm})
	}
	return push.New(pool, log, push.Options{})
}

// serve returns nil after Shutdown and the listener error otherwise.
func serve(srv *http.Server, ln net.Listener) error {
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

const appliedOpsPurgeInterval = 24 * time.Hour

func runAppliedOpsPurge(ctx context.Context, svc *syncsvc.Service, log *slog.Logger) {
	purgeOnce := func() {
		pctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		n, err := svc.PurgeAppliedOps(pctx, syncsvc.AppliedOpsRetention)
		cancel()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Warn("purge applied_ops failed", "err", err)
			return
		}
		if n > 0 {
			log.Info("purged old applied_ops", "deleted", n)
		}
	}

	purgeOnce()
	ticker := time.NewTicker(appliedOpsPurgeInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			purgeOnce()
		}
	}
}
