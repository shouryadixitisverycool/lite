// Package config loads server settings from LITE_* environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Config holds every setting the server reads at startup.
type Config struct {
	// HTTPAddr is the public API listener, e.g. ":8080".
	HTTPAddr string
	// AdminAddr is the pprof listener. Empty means disabled.
	AdminAddr string
	// DatabaseURL is a PostgreSQL connection string. Pool options such as
	// pool_max_conns can go in its query string.
	DatabaseURL string
	LogLevel    slog.Level
	// LogFormat is "json" or "text".
	LogFormat string
	// ShutdownTimeout bounds how long in-flight requests get after SIGTERM.
	ShutdownTimeout time.Duration
	// TrustProxy makes the server take the client IP from the last
	// X-Forwarded-For entry instead of the TCP peer. Only for running behind
	// a reverse proxy that sets that header; otherwise clients can forge it
	// and dodge per-IP rate limits.
	TrustProxy bool
}

// Defaults for optional variables.
const (
	DefaultHTTPAddr        = ":8080"
	DefaultLogFormat       = "json"
	DefaultShutdownTimeout = 15 * time.Second
)

// Load reads the configuration through getenv (os.Getenv in production) and
// returns every problem it finds at once, so a broken .env is fixed in one go.
func Load(getenv func(string) string) (Config, error) {
	c := Config{
		HTTPAddr:        DefaultHTTPAddr,
		LogLevel:        slog.LevelInfo,
		LogFormat:       DefaultLogFormat,
		ShutdownTimeout: DefaultShutdownTimeout,
	}
	var errs []error
	bad := func(name, format string, args ...any) {
		errs = append(errs, fmt.Errorf("%s: %s", name, fmt.Sprintf(format, args...)))
	}

	if v := strings.TrimSpace(getenv("LITE_HTTP_ADDR")); v != "" {
		c.HTTPAddr = v
	}
	if err := checkAddr(c.HTTPAddr); err != nil {
		bad("LITE_HTTP_ADDR", "%v", err)
	}

	c.AdminAddr = strings.TrimSpace(getenv("LITE_ADMIN_ADDR"))
	if c.AdminAddr != "" {
		if err := checkAddr(c.AdminAddr); err != nil {
			bad("LITE_ADMIN_ADDR", "%v", err)
		} else if samePort(c.AdminAddr, c.HTTPAddr) {
			bad("LITE_ADMIN_ADDR", "must use a different port from LITE_HTTP_ADDR (%q); pprof must never be on the public listener", c.HTTPAddr)
		}
	}

	c.DatabaseURL = strings.TrimSpace(getenv("LITE_DATABASE_URL"))
	if c.DatabaseURL == "" {
		bad("LITE_DATABASE_URL", "required, e.g. postgres://lite:secret@localhost:5432/lite?sslmode=disable")
	} else if _, err := pgxpool.ParseConfig(c.DatabaseURL); err != nil {
		// pgx error messages redact the password.
		bad("LITE_DATABASE_URL", "invalid: %v", err)
	}

	if v := strings.TrimSpace(getenv("LITE_LOG_LEVEL")); v != "" {
		if err := c.LogLevel.UnmarshalText([]byte(v)); err != nil {
			bad("LITE_LOG_LEVEL", "got %q, want debug, info, warn or error", v)
		}
	}

	if v := strings.ToLower(strings.TrimSpace(getenv("LITE_LOG_FORMAT"))); v != "" {
		if v != "json" && v != "text" {
			bad("LITE_LOG_FORMAT", "got %q, want json or text", v)
		}
		c.LogFormat = v
	}

	if v := strings.TrimSpace(getenv("LITE_SHUTDOWN_TIMEOUT")); v != "" {
		d, err := time.ParseDuration(v)
		switch {
		case err != nil:
			bad("LITE_SHUTDOWN_TIMEOUT", "got %q, want a duration like 15s", v)
		case d <= 0:
			bad("LITE_SHUTDOWN_TIMEOUT", "must be positive, got %s", d)
		default:
			c.ShutdownTimeout = d
		}
	}

	switch v := strings.ToLower(strings.TrimSpace(getenv("LITE_TRUST_PROXY"))); v {
	case "", "false", "0":
	case "true", "1":
		c.TrustProxy = true
	default:
		bad("LITE_TRUST_PROXY", "got %q, want true or false", v)
	}

	if len(errs) > 0 {
		return Config{}, fmt.Errorf("invalid configuration:\n%w", errors.Join(errs...))
	}
	return c, nil
}

func checkAddr(addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("got %q, want host:port such as :8080 or 127.0.0.1:6060", addr)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 0 || n > 65535 {
		return fmt.Errorf("got %q, port must be a number from 0 to 65535", addr)
	}
	return nil
}

func samePort(a, b string) bool {
	_, pa, _ := net.SplitHostPort(a)
	_, pb, _ := net.SplitHostPort(b)
	return pa == pb && pa != "0"
}
