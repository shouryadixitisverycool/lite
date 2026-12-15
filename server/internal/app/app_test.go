package app

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/config"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

// TestRun starts the whole server against a real database, checks every
// endpoint over real sockets, then shuts it down as SIGTERM would.
func TestRun(t *testing.T) {
	url := dbtest.NewDatabase(t)
	cfg := config.Config{
		HTTPAddr:        "127.0.0.1:0",
		AdminAddr:       "127.0.0.1:0",
		DatabaseURL:     url,
		LogLevel:        slog.LevelDebug,
		ShutdownTimeout: 5 * time.Second,
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrs := make(chan [2]net.Addr, 1)
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, cfg, log, Hooks{Listening: func(p, a net.Addr) { addrs <- [2]net.Addr{p, a} }})
	}()

	var pub, adm string
	select {
	case a := <-addrs:
		pub, adm = "http://"+a[0].String(), "http://"+a[1].String()
	case err := <-done:
		t.Fatalf("Run returned early: %v", err)
	case <-time.After(30 * time.Second):
		t.Fatal("server did not start")
	}

	client := &http.Client{Timeout: 5 * time.Second}
	get := func(url string) (int, []byte) {
		t.Helper()
		resp, err := client.Get(url)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, body
	}

	for _, p := range []string{"/healthz", "/readyz", "/v1/meta"} {
		if code, body := get(pub + p); code != http.StatusOK {
			t.Errorf("GET %s: %d %s", p, code, body)
		}
	}
	_, body := get(pub + "/v1/meta")
	var meta struct{ ProtocolVersion int }
	if err := json.Unmarshal(body, &meta); err != nil || meta.ProtocolVersion < 1 {
		t.Errorf("meta = %s, err = %v", body, err)
	}

	if code, _ := get(pub + "/debug/pprof/"); code != http.StatusNotFound {
		t.Errorf("pprof on public listener: status %d", code)
	}
	if code, _ := get(adm + "/debug/pprof/"); code != http.StatusOK {
		t.Errorf("pprof on admin listener: status %d", code)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("shutdown: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("server did not shut down")
	}
	if _, err := client.Get(pub + "/healthz"); err == nil {
		t.Fatal("server still answering after shutdown")
	}
}

func TestRunFailsOnUnreachableDatabase(t *testing.T) {
	// Grab a free port, then close it so nothing listens there.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cfg := config.Config{
		HTTPAddr:    "127.0.0.1:0",
		DatabaseURL: "postgres://lite:x@" + addr + "/lite?sslmode=disable&connect_timeout=1",
	}
	err = Run(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), Hooks{})
	if err == nil {
		t.Fatal("want error")
	}
	// The real cause must survive, not just "context deadline exceeded".
	if !strings.Contains(err.Error(), "connect") {
		t.Fatalf("error hides the cause: %v", err)
	}
}
