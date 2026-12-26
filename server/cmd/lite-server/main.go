// Command lite-server runs the lite API.
//
// Usage:
//
//	lite-server              run the server (configured by LITE_* env vars)
//	lite-server healthcheck  exit 0 if GET /healthz on this host answers 200
//	lite-server version      print version, commit and protocol versions
//	lite-server admin invite print a sign-up code, and its link if LITE_PUBLIC_URL is set
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/app"
	"github.com/shouryadixitisverycool/lite/server/internal/config"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

func main() {
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "":
		err = serve()
	case "healthcheck":
		err = healthcheck(os.Getenv("LITE_HTTP_ADDR"))
	case "version":
		err = json.NewEncoder(os.Stdout).Encode(version.Get())
	case "admin":
		err = adminCmd(os.Args[2:])
	default:
		err = fmt.Errorf("unknown command %q (want no argument, healthcheck, version or admin)", cmd)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "lite-server:", err)
		os.Exit(1)
	}
}

func serve() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	log := newLogger(os.Stderr, cfg)
	slog.SetDefault(log)

	// The first SIGTERM/SIGINT starts a graceful shutdown. After stop() runs,
	// a second signal kills the process the default way.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-ctx.Done()
		stop()
	}()

	err = app.Run(ctx, cfg, log, app.Hooks{})
	if err != nil && ctx.Err() != nil && errors.Is(err, context.Canceled) {
		// Stopped by a signal while still starting up (e.g. waiting for the
		// database). That's a requested stop, not a failure.
		log.Info("stopped during startup")
		return nil
	}
	if err != nil {
		log.Error("server failed", "err", err)
	}
	return err
}

func newLogger(w io.Writer, cfg config.Config) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "text" {
		return slog.New(slog.NewTextHandler(w, opts))
	}
	return slog.New(slog.NewJSONHandler(w, opts))
}

// healthcheck backs the Docker HEALTHCHECK. The final image has no shell or
// curl, so the binary checks itself.
func healthcheck(addr string) error {
	if addr == "" {
		addr = config.DefaultHTTPAddr
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("LITE_HTTP_ADDR %q: %w", addr, err)
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	url := "http://" + net.JoinHostPort(strings.Trim(host, "[]"), port) + "/healthz"

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// gosec G704 flags the URL as tainted, but it comes from our own
	// LITE_HTTP_ADDR, not from a request.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil) //nolint:gosec // G704, see above
	if err != nil {
		return err
	}
	// No proxy: an HTTP_PROXY in the environment must not reroute a
	// loopback health check.
	client := &http.Client{Transport: &http.Transport{Proxy: nil}}
	resp, err := client.Do(req) //nolint:gosec // G704, see above
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %s", url, resp.Status)
	}
	return nil
}

// adminCmd runs admin subcommands against the database in LITE_DATABASE_URL.
// The only one is "invite", which prints a sign-up code and link. That's how the
// first account gets made: the person running the server runs this, then signs
// up in the app with the code like everyone after them.
func adminCmd(args []string) error {
	if len(args) != 1 || args[0] != "invite" {
		return errors.New("usage: lite-server admin invite")
	}
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, cfg.DatabaseURL, log)
	if err != nil {
		return err
	}
	defer pool.Close()
	// Usually the server has migrated already and this is a no-op. Running it
	// lets the command work before the first server start too.
	if err := db.Migrate(ctx, pool, log); err != nil {
		return err
	}
	acc, err := accounts.New(ctx, pool)
	if err != nil {
		return err
	}
	code, exp, err := acc.CreateInvite(ctx, nil, false)
	if err != nil {
		return err
	}
	fmt.Print(inviteText(cfg.PublicURL, code, exp))
	if cfg.PublicURL == "" {
		fmt.Fprintln(os.Stderr, "Set LITE_PUBLIC_URL to get a link with the server and the code in one.")
	}
	return nil
}

// inviteText is what "admin invite" prints. The code stays alone on the first
// line, because scripts read it from there.
func inviteText(publicURL, code string, exp time.Time) string {
	link := ""
	if publicURL != "" {
		link = accounts.JoinURL(publicURL, code) + "\n"
	}
	return fmt.Sprintf("%s\n%svalid until %s, single use\n", code, link, exp.UTC().Format(time.RFC3339))
}
