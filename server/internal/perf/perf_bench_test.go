package perf

import (
	"context"
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

func startBenchServer(tb testing.TB, opts EmbeddedOptions) *EmbeddedServer {
	tb.Helper()
	adminURL := os.Getenv(dbtest.EnvVar)
	if adminURL == "" {
		tb.Skipf("%s not set; skipping integration benchmark", dbtest.EnvVar)
	}
	if opts.DevicesPerUser <= 0 {
		opts.DevicesPerUser = 2
	}
	es, err := StartEmbeddedServer(context.Background(), adminURL, opts)
	if err != nil {
		tb.Fatalf("start embedded server: %v", err)
	}
	tb.Cleanup(func() {
		if err := es.Close(); err != nil {
			tb.Logf("close embedded server: %v", err)
		}
	})
	return es
}

// TestRunEmbeddedSuite exercises every active scenario end-to-end against a
// real PostgreSQL instance and verifies zero errors and valid reports. Latency
// budgets are enforced by lite-bench without -race, since the race detector
// slows argon2id by ~8-10x. Skips when LITE_TEST_DATABASE_URL is unset.
func TestRunEmbeddedSuite(t *testing.T) {
	t.Parallel()
	es := startBenchServer(t, EmbeddedOptions{Users: 5})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()

	budgets := DefaultBudgets(ProfileCI)
	tokens := es.AllTokens()
	creds := make([]LoginCredentials, len(es.Accounts))
	for i, a := range es.Accounts {
		creds[i] = LoginCredentials{Username: a.Username, Password: a.Password}
	}

	scenarios := []struct {
		sc  Scenario
		cfg RunConfig
	}{
		{
			sc:  NewHTTPGetScenario("healthz", budgets["healthz"].Description, client, es.BaseURL, "/healthz", nil, http.StatusOK),
			cfg: RunConfig{Concurrency: 4, Warmup: 10, Samples: 100},
		},
		{
			sc:  NewHTTPGetScenario("meta", budgets["meta"].Description, client, es.BaseURL, "/v1/meta", nil, http.StatusOK),
			cfg: RunConfig{Concurrency: 4, Warmup: 10, Samples: 100},
		},
		{
			sc:  NewHTTPGetScenario("readyz", budgets["readyz"].Description, client, es.BaseURL, "/readyz", nil, http.StatusOK),
			cfg: RunConfig{Concurrency: 4, Warmup: 10, Samples: 100},
		},
		{
			sc:  NewHTTPGetScenario("auth-me", budgets["auth-me"].Description, client, es.BaseURL, "/v1/me", tokens, http.StatusOK),
			cfg: RunConfig{Concurrency: 4, Warmup: 10, Samples: 100},
		},
		{
			sc:  NewHTTPGetScenario("auth-devices", budgets["auth-devices"].Description, client, es.BaseURL, "/v1/devices", tokens, http.StatusOK),
			cfg: RunConfig{Concurrency: 4, Warmup: 10, Samples: 100},
		},
		{
			sc:  NewLoginScenario(client, es.BaseURL, creds, LoginScenarioOptions{RotateXFF: true}),
			cfg: RunConfig{Concurrency: 4, Warmup: 2, Samples: 8},
		},
	}

	results := make([]ScenarioResult, 0, len(scenarios))
	for _, item := range scenarios {
		b := budgets[item.sc.Name()]
		item.cfg.Budget = &b
		res, err := RunScenario(context.Background(), item.sc, item.cfg)
		if err != nil {
			t.Fatalf("scenario %s failed: %v", item.sc.Name(), err)
		}
		if res.Summary.Errors != 0 || res.Summary.Successes != item.cfg.Samples {
			t.Errorf("scenario %s: successes=%d/%d errors=%d sampleErrors=%v",
				res.Scenario, res.Summary.Successes, item.cfg.Samples, res.Summary.Errors, res.Summary.SampleErrors)
		}
		if res.Summary.P95 <= 0 {
			t.Errorf("scenario %s: expected positive p95, got %s", res.Scenario, res.Summary.P95)
		}
		results = append(results, res)
	}

	t.Log("\n" + FormatMarkdown(NewReport(ProfileCI, "embedded", results)))
}

func BenchmarkGenerateDataset(b *testing.B) {
	cfg := DefaultDatasetConfig()
	b.ReportAllocs()
	for b.Loop() {
		ds := GenerateDataset(cfg)
		if len(ds.Sets) == 0 {
			b.Fatal("empty dataset")
		}
	}
}

func BenchmarkBuildPushBatches(b *testing.B) {
	ds := GenerateDataset(DefaultDatasetConfig())
	userID := ds.Users[0].ID
	ops := ds.PushOpsForUser(userID)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		batches, err := BuildPushBatches(userID, ops, MaxPushBatchOps, MaxPushBatchBytes)
		if err != nil || len(batches) == 0 {
			b.Fatalf("BuildPushBatches: %v", err)
		}
	}
}

func BenchmarkComputeSummary(b *testing.B) {
	samples := make([]time.Duration, 10000)
	for i := range samples {
		samples[i] = time.Duration((i*37)%5000+100) * time.Microsecond
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		s := ComputeSummary(samples, 0, 10*time.Second)
		if s.P95 == 0 {
			b.Fatal("zero p95")
		}
	}
}

func BenchmarkHealthz(b *testing.B) {
	es := startBenchServer(b, EmbeddedOptions{Users: 1})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()
	sc := NewHTTPGetScenario("healthz", "", client, es.BaseURL, "/healthz", nil, http.StatusOK)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkMeta(b *testing.B) {
	es := startBenchServer(b, EmbeddedOptions{Users: 1})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()
	sc := NewHTTPGetScenario("meta", "", client, es.BaseURL, "/v1/meta", nil, http.StatusOK)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkReadyz(b *testing.B) {
	es := startBenchServer(b, EmbeddedOptions{Users: 1})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()
	sc := NewHTTPGetScenario("readyz", "", client, es.BaseURL, "/readyz", nil, http.StatusOK)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkAuthMe(b *testing.B) {
	es := startBenchServer(b, EmbeddedOptions{Users: 5})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()
	sc := NewHTTPGetScenario("auth-me", "", client, es.BaseURL, "/v1/me", es.AllTokens(), http.StatusOK)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkAuthDevices(b *testing.B) {
	es := startBenchServer(b, EmbeddedOptions{Users: 5})
	client := NewHTTPClient(8, 10*time.Second)
	defer client.CloseIdleConnections()
	sc := NewHTTPGetScenario("auth-devices", "", client, es.BaseURL, "/v1/devices", es.AllTokens(), http.StatusOK)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkAuthLogin(b *testing.B) {
	// Advance a synthetic rate-limit clock per iteration so long -benchtime
	// runs measure argon2id + DB insert without tripping the 10-attempt burst.
	var clockNs atomic.Int64
	clockNs.Store(time.Unix(1_800_000_000, 0).UnixNano())
	es := startBenchServer(b, EmbeddedOptions{
		Users: 2,
		Now:   func() time.Time { return time.Unix(0, clockNs.Load()) },
	})
	client := NewHTTPClient(4, 10*time.Second)
	defer client.CloseIdleConnections()
	creds := make([]LoginCredentials, len(es.Accounts))
	for i, a := range es.Accounts {
		creds[i] = LoginCredentials{Username: a.Username, Password: a.Password}
	}
	sc := NewLoginScenario(client, es.BaseURL, creds, LoginScenarioOptions{RotateXFF: true})

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		clockNs.Add(int64(5 * time.Minute))
		if err := sc.RunOne(context.Background(), 0, int64(i)); err != nil {
			b.Fatal(err)
		}
	}
}
