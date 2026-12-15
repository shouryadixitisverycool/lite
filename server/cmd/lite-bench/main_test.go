package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
	"github.com/shouryadixitisverycool/lite/server/internal/perf"
)

func TestCLIHelpDoesNotLeakEnvSecrets(t *testing.T) {
	t.Setenv(dbtest.EnvVar, "postgres://lite:super-secret-db-pass@localhost:5432/lite")
	t.Setenv("LITE_BENCH_TOKEN", "super-secret-bearer-token")
	t.Setenv("LITE_BENCH_PASSWORD", "super-secret-login-password")

	origStderr := os.Stderr
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = w
	code := run([]string{"--help"})
	_ = w.Close()
	os.Stderr = origStderr

	var buf bytes.Buffer
	_, _ = buf.ReadFrom(r)
	_ = r.Close()

	if code != 0 {
		t.Fatalf("--help exited %d, want 0", code)
	}
	out := buf.String()
	for _, secret := range []string{"super-secret-db-pass", "super-secret-bearer-token", "super-secret-login-password"} {
		if strings.Contains(out, secret) {
			t.Fatalf("--help leaked secret %q in output:\n%s", secret, out)
		}
	}
}

func TestCLIListAndBudgetEnforcement(t *testing.T) {
	if code := run([]string{"--list", "--profile=target"}); code != 0 {
		t.Fatalf("--list exited %d, want 0", code)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /v1/meta", func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(15 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"test"}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	dir := t.TempDir()
	jsonPath := filepath.Join(dir, "report.json")
	mdPath := filepath.Join(dir, "report.md")

	// Passing run.
	code := run([]string{
		"--base-url=" + srv.URL,
		"--scenarios=healthz",
		"--concurrency=2",
		"--warmup=2",
		"--samples=10",
		"--budget=healthz=50ms",
		"--json-out=" + jsonPath,
		"--markdown-out=" + mdPath,
		"--enforce-budget",
	})
	if code != 0 {
		t.Fatalf("passing run exited %d, want 0", code)
	}

	raw, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("read json report: %v", err)
	}
	var rep perf.Report
	if err := json.Unmarshal(raw, &rep); err != nil {
		t.Fatalf("unmarshal json report: %v", err)
	}
	if !rep.Passed || len(rep.Results) != 1 || rep.Results[0].Scenario != "healthz" {
		t.Fatalf("unexpected report: %+v", rep)
	}
	if _, err := os.Stat(mdPath); err != nil {
		t.Fatalf("markdown report missing: %v", err)
	}

	// Failing budget run: /v1/meta sleeps 15ms vs 5ms budget -> exit 1.
	code = run([]string{
		"--base-url=" + srv.URL,
		"--scenarios=meta",
		"--concurrency=2",
		"--warmup=1",
		"--samples=6",
		"--budget=meta=5ms",
		"--enforce-budget",
	})
	if code != 1 {
		t.Fatalf("failing budget run exited %d, want 1", code)
	}
}

func TestSelectScenariosValidation(t *testing.T) {
	if _, err := selectScenarios("nonexistent", true, false, false); err == nil {
		t.Fatal("expected error for unknown scenario")
	}
	if _, err := selectScenarios("auth-me", false, false, false); err == nil {
		t.Fatal("expected error for live auth-me without token")
	}
	if _, err := selectScenarios("auth-login", false, false, false); err == nil {
		t.Fatal("expected error for live auth-login without credentials")
	}
	got, err := selectScenarios("", false, true, false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 5 {
		t.Fatalf("got %v, want 5 scenarios (healthz, meta, readyz, auth-me, auth-devices)", got)
	}
}
