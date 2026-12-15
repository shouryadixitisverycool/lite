// Package perf implements latency measurement, performance budgets, synthetic
// multi-year dataset generation, and HTTP load scenarios for lite-server.
package perf

import (
	"fmt"
	"math"
	"slices"
	"sync"
	"time"
)

const maxRecordedErrors = 5

// Summary holds latency distribution and throughput statistics for one run.
type Summary struct {
	TotalRequests   int           `json:"totalRequests"`
	Successes       int           `json:"successes"`
	Errors          int           `json:"errors"`
	ErrorRate       float64       `json:"errorRate"`
	Duration        time.Duration `json:"durationNs"`
	DurationMS      float64       `json:"durationMs"`
	Throughput      float64       `json:"throughputReqPerSec"`
	Min             time.Duration `json:"minNs"`
	Mean            time.Duration `json:"meanNs"`
	P50             time.Duration `json:"p50Ns"`
	P95             time.Duration `json:"p95Ns"`
	P99             time.Duration `json:"p99Ns"`
	Max             time.Duration `json:"maxNs"`
	MinMS           float64       `json:"minMs"`
	MeanMS          float64       `json:"meanMs"`
	P50MS           float64       `json:"p50Ms"`
	P95MS           float64       `json:"p95Ms"`
	P99MS           float64       `json:"p99Ms"`
	MaxMS           float64       `json:"maxMs"`
	AllocBytesPerOp *uint64       `json:"allocBytesPerOp,omitempty"`
	SampleErrors    []string      `json:"sampleErrors,omitempty"`
}

// Collector gathers request latencies and error counts for a scenario run.
// It is safe for concurrent use, and also supports Merging pre-allocated
// per-worker slices to avoid lock contention in hot loops.
type Collector struct {
	mu           sync.Mutex
	samples      []time.Duration
	errors       int
	sampleErrors []string
}

// NewCollector returns a Collector pre-sized for capHint latency samples.
func NewCollector(capHint int) *Collector {
	if capHint < 0 {
		capHint = 0
	}
	return &Collector{
		samples: make([]time.Duration, 0, capHint),
	}
}

// Record adds one completed operation. Errors are counted separately and
// excluded from the latency percentiles so fast failures never skew p95 down.
func (c *Collector) Record(d time.Duration, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err != nil {
		c.errors++
		c.addErrorSampleLocked(err.Error())
		return
	}
	c.samples = append(c.samples, d)
}

// Merge appends a worker's collected latencies and error count in one lock.
func (c *Collector) Merge(samples []time.Duration, errCount int, errMsgs []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.samples = append(c.samples, samples...)
	c.errors += errCount
	for _, msg := range errMsgs {
		c.addErrorSampleLocked(msg)
	}
}

func (c *Collector) addErrorSampleLocked(msg string) {
	if msg == "" || len(c.sampleErrors) >= maxRecordedErrors {
		return
	}
	if slices.Contains(c.sampleErrors, msg) {
		return
	}
	c.sampleErrors = append(c.sampleErrors, msg)
}

// TotalRequests returns the number of recorded successes plus errors without
// sorting samples.
func (c *Collector) TotalRequests() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.samples) + c.errors
}

// Summary computes the final statistics without mutating the collector's
// stored sample order.
func (c *Collector) Summary(wallDuration time.Duration, allocBytesPerOp *uint64) Summary {
	c.mu.Lock()
	copied := slices.Clone(c.samples)
	errCount := c.errors
	errMsgs := slices.Clone(c.sampleErrors)
	c.mu.Unlock()

	s := ComputeSummary(copied, errCount, wallDuration)
	s.SampleErrors = errMsgs
	if allocBytesPerOp != nil {
		v := *allocBytesPerOp
		s.AllocBytesPerOp = &v
	}
	return s
}

// ComputeSummary calculates min, mean, p50, p95, p99, max, error rate, and
// throughput from raw latency samples. The input slice is not modified.
func ComputeSummary(samples []time.Duration, errCount int, wallDuration time.Duration) Summary {
	if errCount < 0 {
		errCount = 0
	}
	total := len(samples) + errCount
	s := Summary{
		TotalRequests: total,
		Successes:     len(samples),
		Errors:        errCount,
		Duration:      wallDuration,
		DurationMS:    DurationMS(wallDuration),
	}
	if total > 0 {
		s.ErrorRate = float64(errCount) / float64(total)
	}
	if wallDuration > 0 && total > 0 {
		s.Throughput = float64(total) / wallDuration.Seconds()
	}
	if len(samples) == 0 {
		return s
	}

	sorted := slices.Clone(samples)
	slices.Sort(sorted)

	var sumNs float64
	for _, d := range sorted {
		sumNs += float64(d)
	}
	mean := time.Duration(math.Round(sumNs / float64(len(sorted))))

	s.Min = sorted[0]
	s.Mean = mean
	s.P50 = Percentile(sorted, 0.50)
	s.P95 = Percentile(sorted, 0.95)
	s.P99 = Percentile(sorted, 0.99)
	s.Max = sorted[len(sorted)-1]

	s.MinMS = DurationMS(s.Min)
	s.MeanMS = DurationMS(s.Mean)
	s.P50MS = DurationMS(s.P50)
	s.P95MS = DurationMS(s.P95)
	s.P99MS = DurationMS(s.P99)
	s.MaxMS = DurationMS(s.Max)
	return s
}

// Percentile returns the nearest-rank q-th percentile (0 <= q <= 1) from a
// pre-sorted ascending slice of durations. Nearest-rank guarantees that at
// least q of samples are <= the returned value and always returns an actual
// observed sample.
func Percentile(sorted []time.Duration, q float64) time.Duration {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	if q <= 0 {
		return sorted[0]
	}
	if q >= 1 {
		return sorted[n-1]
	}
	// Subtract a tiny epsilon before Ceil so exact decimal products like
	// 0.55*100 (= 55.00000000000001 in IEEE-754) do not round up by 1.
	rank := int(math.Ceil(q*float64(n) - 1e-12))
	idx := min(max(rank-1, 0), n-1)
	return sorted[idx]
}

// DurationMS converts d to fractional milliseconds.
func DurationMS(d time.Duration) float64 {
	return float64(d) / float64(time.Millisecond)
}

// FormatDuration renders a duration compactly for Markdown tables.
func FormatDuration(d time.Duration) string {
	switch {
	case d < time.Microsecond:
		return fmt.Sprintf("%dns", d.Nanoseconds())
	case d < time.Millisecond:
		return fmt.Sprintf("%.2fµs", float64(d)/float64(time.Microsecond))
	case d < time.Second:
		return fmt.Sprintf("%.2fms", DurationMS(d))
	default:
		return fmt.Sprintf("%.3fs", d.Seconds())
	}
}
