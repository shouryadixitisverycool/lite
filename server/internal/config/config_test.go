package config

import (
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

const testURL = "postgres://lite:secret@localhost:5432/lite?sslmode=disable"

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadDefaults(t *testing.T) {
	c, err := Load(env(map[string]string{"LITE_DATABASE_URL": testURL}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":8080" || c.AdminAddr != "" || c.LogLevel != slog.LevelInfo ||
		c.LogFormat != "json" || c.ShutdownTimeout != 15*time.Second || c.DatabaseURL != testURL || c.TrustedProxies != nil {
		t.Fatalf("unexpected defaults: %+v", c)
	}
}

func TestLoadAll(t *testing.T) {
	c, err := Load(env(map[string]string{
		"LITE_HTTP_ADDR":          "127.0.0.1:9000",
		"LITE_ADMIN_ADDR":         "127.0.0.1:6060",
		"LITE_DATABASE_URL":       testURL,
		"LITE_LOG_LEVEL":          "debug",
		"LITE_LOG_FORMAT":         "TEXT",
		"LITE_SHUTDOWN_TIMEOUT":   "3s",
		"LITE_TRUSTED_PROXIES":    "127.0.0.1, 172.16.0.0/12,::1",
		"LITE_PUBLIC_URL":         "HTTPS://lite.example.com/",
		"LITE_LIVE_PING_INTERVAL": "2s",
		"LITE_FIREBASE_DIR":       "/firebase",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != "127.0.0.1:9000" || c.AdminAddr != "127.0.0.1:6060" || c.LogLevel != slog.LevelDebug ||
		c.LogFormat != "text" || c.ShutdownTimeout != 3*time.Second ||
		fmt.Sprint(c.TrustedProxies) != "[127.0.0.1/32 172.16.0.0/12 ::1/128]" ||
		c.PublicURL != "https://lite.example.com" || c.LivePingInterval != 2*time.Second ||
		c.FirebaseDir != "/firebase" {
		t.Fatalf("unexpected config: %+v", c)
	}
}

func TestLoadErrors(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		want []string
	}{
		{"missing db url", map[string]string{}, []string{"LITE_DATABASE_URL: required"}},
		{"bad db url", map[string]string{"LITE_DATABASE_URL": "postgres://x:y@host:notaport/db"}, []string{"LITE_DATABASE_URL: invalid"}},
		{"bad http addr", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_HTTP_ADDR": "8080"}, []string{"LITE_HTTP_ADDR"}},
		{"port not a number", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_HTTP_ADDR": ":http"}, []string{"0 to 65535"}},
		{"port out of range", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_HTTP_ADDR": ":99999"}, []string{"0 to 65535"}},
		{"missing port", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_HTTP_ADDR": "localhost:"}, []string{"LITE_HTTP_ADDR"}},
		{"bad admin addr", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_ADMIN_ADDR": "nope"}, []string{"LITE_ADMIN_ADDR"}},
		{"admin on public port", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_ADMIN_ADDR": "127.0.0.1:8080"}, []string{"different port"}},
		{"bad level", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_LOG_LEVEL": "loud"}, []string{"LITE_LOG_LEVEL"}},
		{"bad trusted proxy", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_TRUSTED_PROXIES": "127.0.0.1,caddy"}, []string{"LITE_TRUSTED_PROXIES"}},
		{"bad public url scheme", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_PUBLIC_URL": "ftp://lite.example.com"}, []string{"LITE_PUBLIC_URL"}},
		{"public url with path", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_PUBLIC_URL": "https://lite.example.com/sub"}, []string{"LITE_PUBLIC_URL"}},
		{"bad format", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_LOG_FORMAT": "xml"}, []string{"LITE_LOG_FORMAT"}},
		{"bad timeout", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_SHUTDOWN_TIMEOUT": "soon"}, []string{"LITE_SHUTDOWN_TIMEOUT"}},
		{"negative timeout", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_SHUTDOWN_TIMEOUT": "-1s"}, []string{"must be positive"}},
		{"bad ping interval", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_LIVE_PING_INTERVAL": "often"}, []string{"LITE_LIVE_PING_INTERVAL"}},
		{"slow ping interval", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_LIVE_PING_INTERVAL": "2m"}, []string{"at most 30s"}},
		{"zero ping interval", map[string]string{"LITE_DATABASE_URL": testURL, "LITE_LIVE_PING_INTERVAL": "0s"}, []string{"LITE_LIVE_PING_INTERVAL: must be positive"}},
		{
			"reports every error",
			map[string]string{"LITE_LOG_LEVEL": "loud", "LITE_LOG_FORMAT": "xml"},
			[]string{"LITE_DATABASE_URL", "LITE_LOG_LEVEL", "LITE_LOG_FORMAT"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(env(tt.env))
			if err == nil {
				t.Fatal("want error, got nil")
			}
			for _, w := range tt.want {
				if !strings.Contains(err.Error(), w) {
					t.Errorf("error %q does not mention %q", err, w)
				}
			}
		})
	}
}

func TestLoadDoesNotLeakPassword(t *testing.T) {
	_, err := Load(env(map[string]string{"LITE_DATABASE_URL": "postgres://lite:hunter2@host:notaport/db"}))
	if err == nil {
		t.Fatal("want error")
	}
	if strings.Contains(err.Error(), "hunter2") {
		t.Fatalf("error leaks password: %v", err)
	}
}
