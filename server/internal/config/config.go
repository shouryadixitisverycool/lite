// Package config loads server settings from LITE_* environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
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
	// TrustedProxies are the addresses of reverse proxies in front of the
	// server. For a request from one of them, the client IP is the last
	// X-Forwarded-For entry instead of the TCP peer. Empty means the header
	// is ignored, since clients can forge it to dodge per-IP rate limits.
	TrustedProxies []netip.Prefix
	// PublicURL is the external origin (scheme + host, e.g.
	// https://lite.example.com) used in sign-up and friend
	// invite URLs and deep links.
	// Empty derives the origin from the request.
	PublicURL string
	// LivePingInterval is how often /v1/live pings each socket. Zero uses the
	// protocol default of 30s. Tests shorten it so silent drops show up fast.
	LivePingInterval time.Duration
	// FirebaseDir holds the two Firebase files that turn on push
	// notifications. Empty, or a folder without them, leaves push off.
	FirebaseDir string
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

	if v := strings.TrimSpace(getenv("LITE_LIVE_PING_INTERVAL")); v != "" {
		d, err := time.ParseDuration(v)
		switch {
		case err != nil:
			bad("LITE_LIVE_PING_INTERVAL", "got %q, want a duration like 30s", v)
		case d <= 0:
			bad("LITE_LIVE_PING_INTERVAL", "must be positive, got %s", d)
		case d > 30*time.Second:
			// Clients drop a socket after 50 s of silence. 30 s pings plus
			// the 5 s write timeout leave 15 s of network and timer headroom;
			// slower pings make idle sockets reconnect.
			bad("LITE_LIVE_PING_INTERVAL", "must be at most 30s, got %s", d)
		default:
			c.LivePingInterval = d
		}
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

	for _, f := range strings.Split(getenv("LITE_TRUSTED_PROXIES"), ",") {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		var p netip.Prefix
		var err error
		if strings.Contains(f, "/") {
			p, err = netip.ParsePrefix(f)
		} else {
			var a netip.Addr
			if a, err = netip.ParseAddr(f); err == nil {
				p = netip.PrefixFrom(a, a.BitLen())
			}
		}
		if err != nil {
			bad("LITE_TRUSTED_PROXIES", "got %q, want comma-separated IPs or CIDRs such as 127.0.0.1,172.16.0.0/12", f)
			continue
		}
		c.TrustedProxies = append(c.TrustedProxies, p.Masked())
	}

	c.FirebaseDir = strings.TrimSpace(getenv("LITE_FIREBASE_DIR"))

	if v := strings.TrimSpace(getenv("LITE_PUBLIC_URL")); v != "" {
		u, err := url.Parse(v)
		switch {
		case err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "":
			bad("LITE_PUBLIC_URL", "got %q, want http(s)://host[:port] such as https://lite.example.com", v)
		case u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/"):
			bad("LITE_PUBLIC_URL", "got %q, must be an origin without path, query or credentials", v)
		default:
			c.PublicURL = strings.ToLower(u.Scheme) + "://" + u.Host
		}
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
