package perf

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"runtime"
	"strings"
	"time"
)

// BudgetProfile selects which p95 threshold tier to enforce.
type BudgetProfile string

const (
	// ProfileCI uses thresholds tuned for shared GitHub Actions runners:
	// enough headroom to absorb runner scheduling jitter while still catching
	// real regressions such as missing indexes, N+1 queries, or lock contention.
	ProfileCI BudgetProfile = "ci"
	// ProfileTarget uses the self-hosting Raspberry Pi 5 / production budgets
	// documented in docs/sync/server.md.
	ProfileTarget BudgetProfile = "target"
)

// ParseProfile parses a profile flag ("ci" or "target", with "pi" as an alias
// for "target").
func ParseProfile(s string) (BudgetProfile, error) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "ci":
		return ProfileCI, nil
	case "target", "pi":
		return ProfileTarget, nil
	default:
		return "", fmt.Errorf("unknown budget profile %q (want ci or target)", s)
	}
}

// Budget defines the latency and error bounds for one benchmark scenario.
type Budget struct {
	Scenario     string        `json:"scenario"`
	Description  string        `json:"description"`
	TargetP95    time.Duration `json:"targetP95Ns"`
	TargetP95MS  float64       `json:"targetP95Ms"`
	MaxP95       time.Duration `json:"maxP95Ns"`
	MaxP95MS     float64       `json:"maxP95Ms"`
	MaxErrorRate float64       `json:"maxErrorRate"`
	Exempt50ms   bool          `json:"exempt50ms,omitempty"`
}

// DefaultBudgets returns the budget catalog for profile.
//
// Sync budgets match docs/sync/server.md directly:
//   - sync-pull-fast:    5ms p95
//   - sync-pull-workout: 15ms p95
//   - sync-push-set:     15ms p95
//   - sync-push-import:  150ms p95 (exempt from 50ms target)
//   - sync-pull-first-sync: 150ms p95 (exempt from 50ms target)
//   - live-ws-fanout:    15ms p95 (push commit to friend's "changed" nudge)
//
// Current server endpoint budgets guard the HTTP, Postgres pool, bearer auth
// hot path, and argon2id login semaphore envelope present on main.
func DefaultBudgets(profile BudgetProfile) map[string]Budget {
	type spec struct {
		desc       string
		targetP95  time.Duration
		ciP95      time.Duration
		exempt50ms bool
	}
	specs := map[string]spec{
		// Current server endpoints on main.
		"healthz": {
			desc:      "GET /healthz baseline HTTP + JSON",
			targetP95: 3 * time.Millisecond,
			ciP95:     10 * time.Millisecond,
		},
		"meta": {
			desc:      "GET /v1/meta baseline HTTP + version JSON",
			targetP95: 3 * time.Millisecond,
			ciP95:     10 * time.Millisecond,
		},
		"readyz": {
			desc:      "GET /readyz Postgres pool ping round-trip",
			targetP95: 5 * time.Millisecond,
			ciP95:     15 * time.Millisecond,
		},
		"auth-me": {
			desc:      "GET /v1/me bearer token SHA-256 + DB auth + user lookup",
			targetP95: 10 * time.Millisecond,
			ciP95:     20 * time.Millisecond,
		},
		"auth-devices": {
			desc:      "GET /v1/devices bearer token auth + devices list query",
			targetP95: 10 * time.Millisecond,
			ciP95:     20 * time.Millisecond,
		},
		"auth-login": {
			desc:       "POST /v1/login argon2id (19 MiB, t=2, sem=2) under contention",
			targetP95:  450 * time.Millisecond,
			ciP95:      800 * time.Millisecond,
			exempt50ms: true,
		},

		// Sync and live budgets from docs/sync/server.md, measured against
		// the seeded 3-year, 50,000-set dataset.
		"sync-pull-fast": {
			desc:      "GET /v1/sync/pull nothing changed (fast path)",
			targetP95: 5 * time.Millisecond,
			ciP95:     15 * time.Millisecond,
		},
		"sync-pull-workout": {
			desc:      "GET /v1/sync/pull one friend workout changed (3 round trips)",
			targetP95: 15 * time.Millisecond,
			ciP95:     35 * time.Millisecond,
		},
		"sync-push-set": {
			desc:      "POST /v1/sync/push 1-10 ops (logging a set)",
			targetP95: 15 * time.Millisecond,
			ciP95:     35 * time.Millisecond,
		},
		"sync-push-import": {
			desc:       "POST /v1/sync/push 200 ops (import batch)",
			targetP95:  150 * time.Millisecond,
			ciP95:      300 * time.Millisecond,
			exempt50ms: true,
		},
		"sync-pull-first-sync": {
			desc:       "GET /v1/sync/pull full page of 1,000 rows (first sync)",
			targetP95:  150 * time.Millisecond,
			ciP95:      300 * time.Millisecond,
			exempt50ms: true,
		},
		"live-ws-fanout": {
			desc:      "POST /v1/sync/push 1 set, until a friend's /v1/live socket gets \"changed\"",
			targetP95: 15 * time.Millisecond,
			ciP95:     35 * time.Millisecond,
		},
	}

	out := make(map[string]Budget, len(specs))
	for name, sp := range specs {
		maxP95 := sp.ciP95
		if profile == ProfileTarget {
			maxP95 = sp.targetP95
		}
		out[name] = Budget{
			Scenario:     name,
			Description:  sp.desc,
			TargetP95:    sp.targetP95,
			TargetP95MS:  DurationMS(sp.targetP95),
			MaxP95:       maxP95,
			MaxP95MS:     DurationMS(maxP95),
			MaxErrorRate: 0,
			Exempt50ms:   sp.exempt50ms,
		}
	}
	return out
}

// ApplyBudgetScale multiplies every budget's MaxP95 by scale.
func ApplyBudgetScale(budgets map[string]Budget, scale float64) error {
	if math.IsNaN(scale) || math.IsInf(scale, 0) || scale <= 0 {
		return fmt.Errorf("budget scale must be positive and finite, got %v", scale)
	}
	for k, b := range budgets {
		scaled := time.Duration(math.Round(float64(b.MaxP95) * scale))
		if scaled < time.Microsecond {
			scaled = time.Microsecond
		}
		b.MaxP95 = scaled
		b.MaxP95MS = DurationMS(scaled)
		budgets[k] = b
	}
	return nil
}

// ApplyBudgetOverrides updates MaxP95 for named scenarios from "name=duration"
// overrides. Unknown scenario names create a new Budget entry so ad-hoc
// scenarios can still be gated.
func ApplyBudgetOverrides(budgets map[string]Budget, overrides map[string]time.Duration) error {
	for name, d := range overrides {
		if d <= 0 {
			return fmt.Errorf("budget override for %q must be positive, got %s", name, d)
		}
		b, ok := budgets[name]
		if !ok {
			b = Budget{
				Scenario:    name,
				TargetP95:   d,
				TargetP95MS: DurationMS(d),
			}
		}
		b.MaxP95 = d
		b.MaxP95MS = DurationMS(d)
		budgets[name] = b
	}
	return nil
}

// ScenarioResult pairs a scenario's measured summary with its budget check.
type ScenarioResult struct {
	Scenario    string   `json:"scenario"`
	Description string   `json:"description"`
	Concurrency int      `json:"concurrency"`
	Warmup      int      `json:"warmup"`
	Summary     Summary  `json:"summary"`
	Budget      *Budget  `json:"budget,omitempty"`
	Passed      bool     `json:"passed"`
	Violations  []string `json:"violations,omitempty"`
}

// EvaluateBudget checks summary against budget. If budget is nil, only
// non-empty successes and zero errors are enforced.
func EvaluateBudget(summary Summary, budget *Budget) (bool, []string) {
	var violations []string
	if summary.Successes == 0 {
		violations = append(violations, "no successful requests recorded")
	}

	maxErrRate := 0.0
	if budget != nil {
		maxErrRate = budget.MaxErrorRate
	}
	if summary.ErrorRate > maxErrRate {
		violations = append(violations, fmt.Sprintf(
			"error rate %.2f%% (%d/%d) exceeds budget %.2f%%",
			summary.ErrorRate*100, summary.Errors, summary.TotalRequests, maxErrRate*100,
		))
	}
	if budget != nil && budget.MaxP95 > 0 && summary.Successes > 0 && summary.P95 > budget.MaxP95 {
		violations = append(violations, fmt.Sprintf(
			"p95 %s exceeds budget %s (target %s)",
			FormatDuration(summary.P95), FormatDuration(budget.MaxP95), FormatDuration(budget.TargetP95),
		))
	}
	return len(violations) == 0, violations
}

// Report is the complete output of a benchmark suite run.
type Report struct {
	GeneratedAt time.Time        `json:"generatedAt"`
	Profile     BudgetProfile    `json:"profile"`
	Target      string           `json:"target"`
	GoVersion   string           `json:"goVersion"`
	GOOS        string           `json:"goos"`
	GOARCH      string           `json:"goarch"`
	NumCPU      int              `json:"numCpu"`
	Results     []ScenarioResult `json:"results"`
	Passed      bool             `json:"passed"`
}

// NewReport builds a Report from scenario results and populates runtime metadata.
func NewReport(profile BudgetProfile, target string, results []ScenarioResult) Report {
	passed := len(results) > 0
	for _, r := range results {
		if !r.Passed {
			passed = false
		}
	}
	return Report{
		GeneratedAt: time.Now().UTC(),
		Profile:     profile,
		Target:      target,
		GoVersion:   runtime.Version(),
		GOOS:        runtime.GOOS,
		GOARCH:      runtime.GOARCH,
		NumCPU:      runtime.NumCPU(),
		Results:     results,
		Passed:      passed,
	}
}

// FormatMarkdown renders a GitHub-flavored Markdown latency summary table
// suitable for both stdout and $GITHUB_STEP_SUMMARY.
func FormatMarkdown(r Report) string {
	var b strings.Builder

	status := "PASS"
	if !r.Passed {
		status = "FAIL"
	}

	fmt.Fprintf(&b, "## Server performance report (%s)\n\n", status)
	fmt.Fprintf(&b, "- Profile: `%s` | Target: `%s` | Runtime: `%s` (`%s/%s`, %d CPUs)\n\n",
		r.Profile, r.Target, r.GoVersion, r.GOOS, r.GOARCH, r.NumCPU)

	hasAllocs := false
	for _, res := range r.Results {
		if res.Summary.AllocBytesPerOp != nil {
			hasAllocs = true
			break
		}
	}

	if hasAllocs {
		b.WriteString("| Scenario | Conc | Reqs | Errs | Min | p50 | p95 | p99 | Max | Req/s | Alloc/op | Budget (p95) | Pi target (p95) | Status |\n")
		b.WriteString("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|\n")
	} else {
		b.WriteString("| Scenario | Conc | Reqs | Errs | Min | p50 | p95 | p99 | Max | Req/s | Budget (p95) | Pi target (p95) | Status |\n")
		b.WriteString("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|\n")
	}

	for _, res := range r.Results {
		s := res.Summary
		budgetStr, targetStr := "none", "none"
		if res.Budget != nil && res.Budget.MaxP95 > 0 {
			budgetStr = FormatDuration(res.Budget.MaxP95)
		}
		if res.Budget != nil && res.Budget.TargetP95 > 0 {
			targetStr = FormatDuration(res.Budget.TargetP95)
		}
		resStatus := "PASS"
		if !res.Passed {
			resStatus = "FAIL"
		}
		if hasAllocs {
			allocStr := "-"
			if s.AllocBytesPerOp != nil {
				allocStr = fmt.Sprintf("%d B", *s.AllocBytesPerOp)
			}
			fmt.Fprintf(&b, "| `%s` | %d | %d | %d | %s | %s | %s | %s | %s | %.1f | %s | %s | %s | %s |\n",
				res.Scenario, res.Concurrency, s.TotalRequests, s.Errors,
				FormatDuration(s.Min), FormatDuration(s.P50), FormatDuration(s.P95),
				FormatDuration(s.P99), FormatDuration(s.Max), s.Throughput,
				allocStr, budgetStr, targetStr, resStatus)
		} else {
			fmt.Fprintf(&b, "| `%s` | %d | %d | %d | %s | %s | %s | %s | %s | %.1f | %s | %s | %s |\n",
				res.Scenario, res.Concurrency, s.TotalRequests, s.Errors,
				FormatDuration(s.Min), FormatDuration(s.P50), FormatDuration(s.P95),
				FormatDuration(s.P99), FormatDuration(s.Max), s.Throughput,
				budgetStr, targetStr, resStatus)
		}
	}

	var lowSampleScenarios []string
	for _, res := range r.Results {
		if res.Summary.Successes > 0 && res.Summary.Successes < 20 {
			lowSampleScenarios = append(lowSampleScenarios, fmt.Sprintf("`%s` (%d samples)", res.Scenario, res.Summary.Successes))
		}
	}
	if len(lowSampleScenarios) > 0 {
		fmt.Fprintf(&b, "\nNote: low sample count (%s); nearest-rank p95/p99 equals max below 20 samples.\n",
			strings.Join(lowSampleScenarios, ", "))
	}

	var failed []ScenarioResult
	for _, res := range r.Results {
		if !res.Passed {
			failed = append(failed, res)
		}
	}
	if len(failed) > 0 {
		b.WriteString("\n### Budget violations\n\n")
		for _, res := range failed {
			for _, v := range res.Violations {
				fmt.Fprintf(&b, "- `%s`: %s\n", res.Scenario, v)
			}
			for _, errMsg := range res.Summary.SampleErrors {
				fmt.Fprintf(&b, "  - sample error: `%s`\n", errMsg)
			}
		}
	}

	return b.String()
}

// WriteJSON encodes r as formatted JSON to w.
func WriteJSON(w io.Writer, r Report) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(r)
}
