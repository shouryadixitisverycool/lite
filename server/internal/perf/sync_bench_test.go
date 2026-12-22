package perf

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// seededEnv is one 50k-set embedded server shared by every sync benchmark
// and query-plan test in this package. Seeding takes a few seconds, so it
// happens once per `go test` process and TestMain tears it down.
//
// Tests and benchmarks write to it: they add sets and workouts, and the plan
// test deletes rows it created. Build cursors and other state from the
// database at the start of each test or benchmark, never across them.
var seededEnv struct {
	once    sync.Once
	es      *EmbeddedServer
	ds      *Dataset
	fixture *SyncFixture
	client  *http.Client
	err     error
}

func TestMain(m *testing.M) {
	code := m.Run()
	if seededEnv.es != nil {
		seededEnv.client.CloseIdleConnections()
		_ = seededEnv.es.Close()
	}
	os.Exit(code)
}

// seededMu serializes the tests that share the seeded server. They write to
// it or read its query plans, so they mustn't overlap each other, but they
// can overlap the package's CPU-only tests.
var seededMu sync.Mutex

// seededTest is seeded for tests: it marks t parallel and holds seededMu
// until t ends.
func seededTest(t *testing.T) (*EmbeddedServer, *SyncFixture) {
	t.Helper()
	t.Parallel()
	seededMu.Lock()
	t.Cleanup(seededMu.Unlock)
	return seeded(t)
}

func seeded(tb testing.TB) (*EmbeddedServer, *SyncFixture) {
	tb.Helper()
	adminURL := os.Getenv(dbtest.EnvVar)
	if adminURL == "" {
		tb.Skipf("%s not set; skipping 50k-set benchmark", dbtest.EnvVar)
	}
	seededEnv.once.Do(func() {
		ctx := context.Background()
		seededEnv.ds = defaultDataset()
		seededEnv.es, seededEnv.err = StartEmbeddedServer(ctx, adminURL, EmbeddedOptions{
			Dataset:            seededEnv.ds,
			DevicesPerUser:     2,
			LiveCoalesceWindow: time.Millisecond,
		})
		if seededEnv.err != nil {
			return
		}
		seededEnv.client = NewHTTPClient(8, 30*time.Second)
		seededEnv.fixture, seededEnv.err = NewSyncFixture(ctx, seededEnv.es, seededEnv.ds, seededEnv.client)
	})
	if seededEnv.err != nil {
		tb.Fatalf("start seeded server: %v", seededEnv.err)
	}
	return seededEnv.es, seededEnv.fixture
}

// rawOpsFromPayload decodes a push body into the []RawOp the HTTP handler
// hands to sync.Service.Push.
func rawOpsFromPayload(tb testing.TB, payload []byte) []syncsvc.RawOp {
	tb.Helper()
	var body struct {
		Ops []map[string]json.RawMessage `json:"ops"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		tb.Fatal(err)
	}
	out := make([]syncsvc.RawOp, len(body.Ops))
	for i, m := range body.Ops {
		var s string
		if err := json.Unmarshal(m["opId"], &s); err != nil {
			tb.Fatal(err)
		}
		id, ok := syncsvc.ParseUUIDString(s)
		if !ok {
			tb.Fatalf("bad opId %q", s)
		}
		f, has := m["fields"]
		out[i] = syncsvc.RawOp{OpID: id, Entity: m["entity"], ID: m["id"], Kind: m["kind"], Fields: f, HasFld: has}
	}
	return out
}

// encodeResponse is what httpapi.writeJSON does with the result, minus gzip.
func encodeResponse(b *testing.B, v any) {
	if err := json.NewEncoder(io.Discard).Encode(v); err != nil {
		b.Fatal(err)
	}
}

func BenchmarkSyncPullFast(b *testing.B) {
	es, fx := seeded(b)
	ctx := context.Background()
	cursor, err := fx.cursorAtTip(ctx, 0, nil)
	if err != nil {
		b.Fatal(err)
	}
	uid := es.Users[0].ID
	b.ReportAllocs()
	for b.Loop() {
		resp, err := es.Sync.Pull(ctx, uid, syncsvc.ProtocolSocial, cursor, syncsvc.DefaultPullLimit)
		if err != nil {
			b.Fatal(err)
		}
		if len(resp.Workouts) != 0 || resp.HasMore {
			b.Fatalf("fast path returned %d workouts, hasMore=%v", len(resp.Workouts), resp.HasMore)
		}
		encodeResponse(b, resp)
	}
}

func BenchmarkSyncPullWorkout(b *testing.B) {
	es, fx := seeded(b)
	ctx := context.Background()
	// A fresh workout, like the lite-bench scenario, so sets piled up by
	// earlier tests in this process don't change what this measures.
	if err := fx.startLiveWorkout(ctx, 1); err != nil {
		b.Fatal(err)
	}
	if err := fx.pushSets(ctx, 1, 0, 1); err != nil {
		b.Fatal(err)
	}
	friend := es.Users[1].ID
	cursor, err := fx.cursorAtTip(ctx, 0, &friend)
	if err != nil {
		b.Fatal(err)
	}
	uid := es.Users[0].ID
	b.ReportAllocs()
	for b.Loop() {
		resp, err := es.Sync.Pull(ctx, uid, syncsvc.ProtocolSocial, cursor, syncsvc.DefaultPullLimit)
		if err != nil {
			b.Fatal(err)
		}
		if len(resp.Workouts) != 1 {
			b.Fatalf("want 1 workout, got %d", len(resp.Workouts))
		}
		encodeResponse(b, resp)
	}
}

func BenchmarkSyncPullFirstPage(b *testing.B) {
	es, _ := seeded(b)
	ctx := context.Background()
	uid := es.Users[0].ID
	b.ReportAllocs()
	for b.Loop() {
		resp, err := es.Sync.Pull(ctx, uid, syncsvc.ProtocolSocial, "", DefaultFirstSyncLimit)
		if err != nil {
			b.Fatal(err)
		}
		if !resp.HasMore {
			b.Fatal("first page should have more")
		}
		encodeResponse(b, resp)
	}
}

func BenchmarkSyncPushSet(b *testing.B) {
	es, fx := seeded(b)
	ctx := context.Background()
	u := es.Users[2]
	// Payload generation is client work; keep it out of the timed loop.
	const pre = 64
	batches := make([][]syncsvc.RawOp, pre)
	refill := func() {
		for i := range batches {
			p, err := fx.setLogPayload(2, 1+i%3)
			if err != nil {
				b.Fatal(err)
			}
			batches[i] = rawOpsFromPayload(b, p)
		}
	}
	refill()
	b.ReportAllocs()
	i := 0
	for b.Loop() {
		if i == pre {
			b.StopTimer()
			refill()
			i = 0
			b.StartTimer()
		}
		resp, err := es.Sync.Push(ctx, u.ID, u.DeviceIDs[0], batches[i])
		i++
		if err != nil {
			b.Fatal(err)
		}
		for _, r := range resp.Results {
			if r.Status != "applied" {
				b.Fatalf("op %s: %s %s", r.OpID, r.Status, r.Code)
			}
		}
		encodeResponse(b, resp)
	}
}

// BenchmarkSyncPullFirstPageHTTP runs the full handler stack in-process:
// protocol check, bearer auth, pull, JSON encoding and gzip.
func BenchmarkSyncPullFirstPageHTTP(b *testing.B) {
	es, _ := seeded(b)
	h := es.srv.Handler
	tok := es.Users[0].Tokens[1]
	b.ReportAllocs()
	for b.Loop() {
		req := httptest.NewRequest(http.MethodGet, "/v1/sync/pull?limit=1000", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Accept-Encoding", "gzip")
		SetProtocolHeader(req)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
			b.Fatalf("status %d encoding %q", rec.Code, rec.Header().Get("Content-Encoding"))
		}
	}
}

// BenchmarkLiveFanout measures NotifyPush to a friend's socket receiving
// the nudge, with no database work in the loop.
func BenchmarkLiveFanout(b *testing.B) {
	es, fx := seeded(b)
	sc := fx.LiveFanoutScenario("").(*liveFanoutScenario)
	ctx := context.Background()
	if err := sc.Prepare(ctx); err != nil {
		b.Fatal(err)
	}
	defer func() { _ = sc.Cleanup(ctx) }()
	owner := es.Users[0]
	inbox := sc.inbox[1]
	// One timer for the whole run, reset each iteration, so the deadline
	// doesn't add a timer allocation to every sample.
	deadline := time.NewTimer(time.Hour)
	defer deadline.Stop()
	b.ReportAllocs()
	for b.Loop() {
		es.Live.NotifyPush(owner.ID, uuid.Nil, true)
		deadline.Reset(5 * time.Second)
		for waiting := true; waiting; {
			select {
			case got, ok := <-inbox:
				if !ok {
					b.Fatal("live socket closed")
				}
				waiting = got != owner.ID
			case <-deadline.C:
				b.Fatal("no changed nudge within 5s")
			}
		}
		// The 1 ms coalescing window would otherwise delay the next nudge.
		b.StopTimer()
		time.Sleep(1100 * time.Microsecond)
		b.StartTimer()
	}
}

// TestSyncScenarios runs every 50k-set sync and live scenario briefly and
// checks for zero errors. Latency budgets are enforced by lite-bench, not
// here, because -race slows everything down.
func TestSyncScenarios(t *testing.T) {
	_, fx := seededTest(t)
	budgets := DefaultBudgets(ProfileCI)
	scenarios := []struct {
		sc   Scenario
		conc int
	}{
		{fx.SyncPullFastScenario(budgets["sync-pull-fast"].Description), 4},
		{fx.SyncPullWorkoutScenario(budgets["sync-pull-workout"].Description), 4},
		{fx.SyncPullFirstSyncScenario(budgets["sync-pull-first-sync"].Description), 2},
		{fx.SyncPushSetScenario(budgets["sync-push-set"].Description), 4},
		{fx.SyncPushImportScenario(budgets["sync-push-import"].Description), 2},
		{fx.LiveFanoutScenario(budgets["live-ws-fanout"].Description), 1},
	}
	var results []ScenarioResult
	for _, s := range scenarios {
		cfg := RunConfig{Concurrency: s.conc, Warmup: 2, Samples: 20, Timeout: 30 * time.Second}
		res, err := RunScenario(context.Background(), s.sc, cfg)
		if err != nil {
			t.Fatalf("%s: %v", s.sc.Name(), err)
		}
		if res.Summary.Errors != 0 || res.Summary.Successes != cfg.Samples {
			t.Errorf("%s: successes=%d/%d errors=%d sample errors=%v",
				res.Scenario, res.Summary.Successes, cfg.Samples, res.Summary.Errors, res.Summary.SampleErrors)
		}
		results = append(results, res)
	}
	t.Log("\n" + FormatMarkdown(NewReport(ProfileCI, "embedded 50k-set", results)))
}
