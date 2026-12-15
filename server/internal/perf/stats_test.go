package perf

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPercentile(t *testing.T) {
	if got := Percentile(nil, 0.95); got != 0 {
		t.Fatalf("empty slice: got %s, want 0", got)
	}

	single := []time.Duration{42 * time.Millisecond}
	for _, q := range []float64{0, 0.5, 0.95, 0.99, 1} {
		if got := Percentile(single, q); got != 42*time.Millisecond {
			t.Fatalf("single q=%v: got %s, want 42ms", q, got)
		}
	}

	// 1ms..100ms inclusive.
	hundred := make([]time.Duration, 100)
	for i := range hundred {
		hundred[i] = time.Duration(i+1) * time.Millisecond
	}
	cases := []struct {
		q    float64
		want time.Duration
	}{
		{-0.1, 1 * time.Millisecond},
		{0.0, 1 * time.Millisecond},
		{0.50, 50 * time.Millisecond},
		{0.55, 55 * time.Millisecond}, // IEEE-754 0.55*100 = 55.00000000000001
		{0.95, 95 * time.Millisecond},
		{0.99, 99 * time.Millisecond},
		{1.0, 100 * time.Millisecond},
		{1.5, 100 * time.Millisecond},
	}
	for _, tc := range cases {
		if got := Percentile(hundred, tc.q); got != tc.want {
			t.Errorf("Percentile(1..100, %v) = %s, want %s", tc.q, got, tc.want)
		}
	}

	// 20 elements: 95% of 20 is 19, so the 19th element satisfies P(X <= p95) >= 0.95.
	twenty := make([]time.Duration, 20)
	for i := range twenty {
		twenty[i] = time.Duration(i+1) * time.Millisecond
	}
	if got := Percentile(twenty, 0.95); got != 19*time.Millisecond {
		t.Fatalf("Percentile(1..20, 0.95) = %s, want 19ms", got)
	}
	// 99% of 20 is 19.8 -> rank 20 -> 20ms.
	if got := Percentile(twenty, 0.99); got != 20*time.Millisecond {
		t.Fatalf("Percentile(1..20, 0.99) = %s, want 20ms", got)
	}
}

func TestComputeSummaryDoesNotMutateInput(t *testing.T) {
	in := []time.Duration{
		50 * time.Millisecond,
		10 * time.Millisecond,
		30 * time.Millisecond,
		20 * time.Millisecond,
		40 * time.Millisecond,
	}
	orig := append([]time.Duration(nil), in...)

	s := ComputeSummary(in, 1, 2*time.Second)
	for i := range in {
		if in[i] != orig[i] {
			t.Fatalf("input mutated at %d: got %s, want %s", i, in[i], orig[i])
		}
	}

	if s.TotalRequests != 6 || s.Successes != 5 || s.Errors != 1 {
		t.Fatalf("counts = %+v", s)
	}
	if s.Min != 10*time.Millisecond || s.Mean != 30*time.Millisecond || s.P50 != 30*time.Millisecond || s.Max != 50*time.Millisecond {
		t.Fatalf("latencies = %+v", s)
	}
	if s.Throughput != 3.0 {
		t.Fatalf("throughput = %v, want 3.0", s.Throughput)
	}
}

func TestCollectorConcurrent(t *testing.T) {
	c := NewCollector(100)
	var wg sync.WaitGroup
	for g := range 8 {
		wg.Go(func() {
			for i := range 25 {
				if i == 0 && g%2 == 0 {
					c.Record(time.Millisecond, errors.New("boom"))
					continue
				}
				c.Record(time.Duration(i+1)*time.Millisecond, nil)
			}
		})
	}
	wg.Wait()

	alloc := uint64(1024)
	s := c.Summary(time.Second, &alloc)
	if s.TotalRequests != 200 || s.Errors != 4 || s.Successes != 196 {
		t.Fatalf("unexpected counts: %+v", s)
	}
	if len(s.SampleErrors) != 1 || s.SampleErrors[0] != "boom" {
		t.Fatalf("sampleErrors = %v", s.SampleErrors)
	}
	if s.AllocBytesPerOp == nil || *s.AllocBytesPerOp != 1024 {
		t.Fatalf("allocBytesPerOp = %v", s.AllocBytesPerOp)
	}
}

func TestEvaluateBudgetAndReport(t *testing.T) {
	budgets := DefaultBudgets(ProfileTarget)
	if budgets["sync-pull-fast"].MaxP95 != 5*time.Millisecond {
		t.Fatalf("sync-pull-fast target = %s, want 5ms", budgets["sync-pull-fast"].MaxP95)
	}
	if budgets["sync-pull-workout"].MaxP95 != 15*time.Millisecond {
		t.Fatalf("sync-pull-workout target = %s, want 15ms", budgets["sync-pull-workout"].MaxP95)
	}
	if budgets["sync-push-set"].MaxP95 != 15*time.Millisecond {
		t.Fatalf("sync-push-set target = %s, want 15ms", budgets["sync-push-set"].MaxP95)
	}
	if budgets["sync-push-import"].MaxP95 != 150*time.Millisecond || !budgets["sync-push-import"].Exempt50ms {
		t.Fatalf("sync-push-import = %+v", budgets["sync-push-import"])
	}
	if budgets["sync-pull-first-sync"].MaxP95 != 150*time.Millisecond || !budgets["sync-pull-first-sync"].Exempt50ms {
		t.Fatalf("sync-pull-first = %+v", budgets["sync-pull-first-sync"])
	}

	b := budgets["auth-me"]
	okSummary := ComputeSummary([]time.Duration{2 * time.Millisecond, 5 * time.Millisecond}, 0, time.Second)
	if passed, viols := EvaluateBudget(okSummary, &b); !passed || len(viols) != 0 {
		t.Fatalf("expected pass, got passed=%v viols=%v", passed, viols)
	}

	slowSummary := ComputeSummary([]time.Duration{25 * time.Millisecond}, 0, time.Second)
	if passed, viols := EvaluateBudget(slowSummary, &b); passed || len(viols) != 1 {
		t.Fatalf("expected p95 violation, got passed=%v viols=%v", passed, viols)
	}

	errSummary := ComputeSummary([]time.Duration{1 * time.Millisecond}, 1, time.Second)
	if passed, viols := EvaluateBudget(errSummary, &b); passed || len(viols) == 0 {
		t.Fatalf("expected error-rate violation, got passed=%v viols=%v", passed, viols)
	}

	emptySummary := ComputeSummary(nil, 0, time.Second)
	if passed, _ := EvaluateBudget(emptySummary, &b); passed {
		t.Fatal("empty run must fail budget evaluation")
	}

	if err := ApplyBudgetScale(budgets, 2.0); err != nil {
		t.Fatal(err)
	}
	if budgets["auth-me"].MaxP95 != 20*time.Millisecond {
		t.Fatalf("scaled auth-me = %s, want 20ms", budgets["auth-me"].MaxP95)
	}
	if err := ApplyBudgetOverrides(budgets, map[string]time.Duration{"auth-me": 12 * time.Millisecond}); err != nil {
		t.Fatal(err)
	}
	if budgets["auth-me"].MaxP95 != 12*time.Millisecond {
		t.Fatalf("overridden auth-me = %s, want 12ms", budgets["auth-me"].MaxP95)
	}

	rep := NewReport(ProfileCI, "embedded", []ScenarioResult{
		{Scenario: "healthz", Concurrency: 8, Summary: okSummary, Budget: &b, Passed: true},
		{Scenario: "auth-me", Concurrency: 8, Summary: slowSummary, Budget: &b, Passed: false, Violations: []string{"p95 25.00ms exceeds budget 10.00ms"}},
	})
	if rep.Passed {
		t.Fatal("report should be failed when any scenario fails")
	}
	md := FormatMarkdown(rep)
	for _, want := range []string{"(FAIL)", "| `healthz` |", "| `auth-me` |", "### Budget violations"} {
		if !strings.Contains(md, want) {
			t.Errorf("markdown missing %q:\n%s", want, md)
		}
	}

	var buf bytes.Buffer
	if err := WriteJSON(&buf, rep); err != nil {
		t.Fatal(err)
	}
	var decoded Report
	if err := json.Unmarshal(buf.Bytes(), &decoded); err != nil {
		t.Fatalf("json round-trip: %v", err)
	}
	if len(decoded.Results) != 2 || decoded.Passed {
		t.Fatalf("decoded report = %+v", decoded)
	}
}
