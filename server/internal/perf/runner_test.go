package perf

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestRunScenarioSamplesAndWarmup(t *testing.T) {
	var warmupCalls, measuredCalls atomic.Int64
	prepared := false
	cleaned := false

	sc := FuncScenario{
		ScenarioName: "synthetic",
		ScenarioDesc: "test scenario",
		PrepareFn: func(context.Context) error {
			prepared = true
			return nil
		},
		RunFn: func(_ context.Context, _ int, seq int64) error {
			if seq < 0 {
				warmupCalls.Add(1)
				return nil
			}
			measuredCalls.Add(1)
			time.Sleep(100 * time.Microsecond)
			return nil
		},
		CleanupFn: func(context.Context) error {
			cleaned = true
			return nil
		},
	}

	budget := Budget{
		Scenario:  "synthetic",
		TargetP95: 50 * time.Millisecond,
		MaxP95:    50 * time.Millisecond,
	}
	res, err := RunScenario(context.Background(), sc, RunConfig{
		Concurrency:   4,
		Warmup:        8,
		Samples:       40,
		MeasureAllocs: true,
		Budget:        &budget,
	})
	if err != nil {
		t.Fatalf("RunScenario: %v", err)
	}
	if !prepared || !cleaned {
		t.Fatalf("lifecycle hooks: prepared=%v cleaned=%v", prepared, cleaned)
	}
	if warmupCalls.Load() != 8 {
		t.Fatalf("warmup calls = %d, want 8", warmupCalls.Load())
	}
	if measuredCalls.Load() != 40 {
		t.Fatalf("measured calls = %d, want 40", measuredCalls.Load())
	}
	if !res.Passed || res.Summary.TotalRequests != 40 || res.Summary.Errors != 0 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if res.Summary.AllocBytesPerOp == nil {
		t.Fatal("expected AllocBytesPerOp when MeasureAllocs is true")
	}
}

func TestRunScenarioDuration(t *testing.T) {
	sc := FuncScenario{
		ScenarioName: "timed",
		RunFn: func(context.Context, int, int64) error {
			time.Sleep(2 * time.Millisecond)
			return nil
		},
	}
	res, err := RunScenario(context.Background(), sc, RunConfig{
		Concurrency: 2,
		Duration:    60 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("RunScenario: %v", err)
	}
	if res.Summary.Successes < 10 {
		t.Fatalf("expected >= 10 ops in 60ms, got %d", res.Summary.Successes)
	}
}

func TestRunScenarioDurationRecordsStalledRequests(t *testing.T) {
	// First request is fast; subsequent requests stall past Duration and hit
	// per-op Timeout. The stalled request must be counted as an error (and fail
	// the budget) rather than disappearing when Duration fires.
	sc := FuncScenario{
		ScenarioName: "stalled-duration",
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			if seq == 1 {
				return nil
			}
			<-ctx.Done()
			return ctx.Err()
		},
	}
	budget := Budget{Scenario: "stalled-duration", MaxP95: 50 * time.Millisecond}
	res, err := RunScenario(context.Background(), sc, RunConfig{
		Concurrency: 1,
		Duration:    20 * time.Millisecond,
		Timeout:     40 * time.Millisecond,
		Budget:      &budget,
	})
	if err != nil {
		t.Fatalf("RunScenario: %v", err)
	}
	if res.Summary.Errors == 0 {
		t.Fatalf("expected stalled request to be counted as an error, got %+v", res.Summary)
	}
	if res.Passed {
		t.Fatal("budget must fail when a request stalls and times out during --duration")
	}
}

func TestRunScenarioWarmupAllFailAborts(t *testing.T) {
	sc := FuncScenario{
		ScenarioName: "broken",
		RunFn: func(context.Context, int, int64) error {
			return errors.New("connection refused")
		},
	}
	_, err := RunScenario(context.Background(), sc, RunConfig{
		Concurrency: 2,
		Warmup:      4,
		Samples:     20,
	})
	if err == nil {
		t.Fatal("expected error when all warmup attempts fail")
	}
}

func TestRunScenarioBudgetFailureOnErrors(t *testing.T) {
	sc := FuncScenario{
		ScenarioName: "flaky",
		RunFn: func(_ context.Context, _ int, seq int64) error {
			if seq > 0 && seq%5 == 0 {
				return errors.New("http 500")
			}
			return nil
		},
	}
	budget := Budget{Scenario: "flaky", MaxP95: time.Second, MaxErrorRate: 0}
	res, err := RunScenario(context.Background(), sc, RunConfig{
		Concurrency: 2,
		Warmup:      2,
		Samples:     20,
		Budget:      &budget,
	})
	if err != nil {
		t.Fatalf("RunScenario: %v", err)
	}
	if res.Passed {
		t.Fatal("expected budget failure when errors occur")
	}
	if res.Summary.Errors != 4 || res.Summary.Successes != 16 {
		t.Fatalf("unexpected counts: %+v", res.Summary)
	}
}

func TestRunScenarioPropagatesCleanupErrorAndParentCancel(t *testing.T) {
	cleanupErr := errors.New("logout failed")
	sc := FuncScenario{
		ScenarioName: "cleanup-fail",
		RunFn:        func(context.Context, int, int64) error { return nil },
		CleanupFn:    func(context.Context) error { return cleanupErr },
	}
	if _, err := RunScenario(context.Background(), sc, RunConfig{Concurrency: 1, Samples: 2}); !errors.Is(err, cleanupErr) {
		t.Fatalf("expected cleanup error, got %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	slow := FuncScenario{
		ScenarioName: "cancel-me",
		RunFn: func(_ context.Context, _ int, seq int64) error {
			if seq == 2 {
				cancel()
			}
			time.Sleep(5 * time.Millisecond)
			return nil
		},
	}
	if _, err := RunScenario(ctx, slow, RunConfig{Concurrency: 1, Samples: 100}); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

func TestLoginScenarioLiveValidationAndCleanup(t *testing.T) {
	var loginBody atomic.Value
	var logoutStatus atomic.Int32
	var logoutCalls atomic.Int32

	loginBody.Store(`{"token":"tok-abc"}`)
	logoutStatus.Store(http.StatusNoContent)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/login":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(loginBody.Load().(string)))
		case "/v1/logout":
			logoutCalls.Add(1)
			w.WriteHeader(int(logoutStatus.Load()))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := NewHTTPClient(2, 5*time.Second)
	defer client.CloseIdleConnections()
	creds := []LoginCredentials{{Username: "sam", Password: "password123"}}

	// 1. Valid login + HTTP 204 logout cleanup succeeds.
	sc := NewLoginScenario(client, srv.URL, creds, LoginScenarioOptions{CleanupTokens: true})
	res, err := RunScenario(context.Background(), sc, RunConfig{Concurrency: 1, Samples: 2})
	if err != nil {
		t.Fatalf("expected clean live login run, got %v", err)
	}
	if res.Summary.Successes != 2 || logoutCalls.Load() != 2 {
		t.Fatalf("successes=%d logoutCalls=%d, want 2/2", res.Summary.Successes, logoutCalls.Load())
	}

	// 2. Malformed or missing-token login response counts as an error regardless
	// of whether CleanupTokens is enabled.
	for _, cleanup := range []bool{false, true} {
		loginBody.Store(`{"token":""}`)
		sc = NewLoginScenario(client, srv.URL, creds, LoginScenarioOptions{CleanupTokens: cleanup})
		res, err = RunScenario(context.Background(), sc, RunConfig{Concurrency: 1, Samples: 2})
		if err != nil {
			t.Fatalf("RunScenario(cleanup=%v) returned unexpected err: %v", cleanup, err)
		}
		if res.Summary.Errors != 2 {
			t.Fatalf("missing token (cleanup=%v) errors = %d, want 2", cleanup, res.Summary.Errors)
		}

		loginBody.Store(`not-json`)
		sc = NewLoginScenario(client, srv.URL, creds, LoginScenarioOptions{CleanupTokens: cleanup})
		res, err = RunScenario(context.Background(), sc, RunConfig{Concurrency: 1, Samples: 1})
		if err != nil {
			t.Fatalf("RunScenario(cleanup=%v) returned unexpected err: %v", cleanup, err)
		}
		if res.Summary.Errors != 1 {
			t.Fatalf("malformed json (cleanup=%v) errors = %d, want 1", cleanup, res.Summary.Errors)
		}
	}

	// 3. Failing logout surfaces a cleanup error from RunScenario.
	loginBody.Store(`{"token":"tok-xyz"}`)
	logoutStatus.Store(http.StatusInternalServerError)
	sc = NewLoginScenario(client, srv.URL, creds, LoginScenarioOptions{CleanupTokens: true})
	if _, err := RunScenario(context.Background(), sc, RunConfig{Concurrency: 1, Samples: 1}); err == nil {
		t.Fatal("expected cleanup error when /v1/logout returns 500")
	}
}

func TestRedactURL(t *testing.T) {
	got := RedactURL("https://alice:supersecret@lite.example.com:8443/v1")
	want := "https://redacted@lite.example.com:8443/v1"
	if got != want {
		t.Fatalf("RedactURL = %q, want %q", got, want)
	}
	plain := "http://localhost:8080"
	if got := RedactURL(plain); got != plain {
		t.Fatalf("RedactURL(%q) = %q", plain, got)
	}
}
