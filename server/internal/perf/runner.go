package perf

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Scenario is one repeatable operation measured by RunScenario.
// Sync and HTTP load tests implement this interface.
type Scenario interface {
	// Name is the stable identifier used in budgets, reports, and CLI flags.
	Name() string
	// Description explains what the scenario exercises.
	Description() string
	// RunOne executes a single measured operation. workerID is in
	// [0, Concurrency) and seq is a monotonically increasing operation index.
	RunOne(ctx context.Context, workerID int, seq int64) error
}

// Preparer is an optional hook a Scenario can implement for one-time setup
// before warm-up starts.
type Preparer interface {
	Prepare(ctx context.Context) error
}

// Cleaner is an optional hook a Scenario can implement for cleanup after
// measurement finishes.
type Cleaner interface {
	Cleanup(ctx context.Context) error
}

// FuncScenario adapts a function to Scenario.
type FuncScenario struct {
	ScenarioName string
	ScenarioDesc string
	PrepareFn    func(ctx context.Context) error
	RunFn        func(ctx context.Context, workerID int, seq int64) error
	CleanupFn    func(ctx context.Context) error
}

// Name returns ScenarioName.
func (f FuncScenario) Name() string { return f.ScenarioName }

// Description returns ScenarioDesc.
func (f FuncScenario) Description() string { return f.ScenarioDesc }

// Prepare invokes PrepareFn if set.
func (f FuncScenario) Prepare(ctx context.Context) error {
	if f.PrepareFn == nil {
		return nil
	}
	return f.PrepareFn(ctx)
}

// RunOne invokes RunFn.
func (f FuncScenario) RunOne(ctx context.Context, workerID int, seq int64) error {
	return f.RunFn(ctx, workerID, seq)
}

// Cleanup invokes CleanupFn if set.
func (f FuncScenario) Cleanup(ctx context.Context) error {
	if f.CleanupFn == nil {
		return nil
	}
	return f.CleanupFn(ctx)
}

// RunConfig controls how RunScenario executes a Scenario.
type RunConfig struct {
	// Concurrency is the number of concurrent worker goroutines (>= 1).
	Concurrency int
	// Warmup is the number of unmeasured warm-up operations executed before
	// timing starts.
	Warmup int
	// Samples is the fixed total number of measured operations. Either Samples
	// or Duration (or both) must be positive. When both are set, execution
	// stops at whichever limit is reached first.
	Samples int
	// Duration bounds how long the measured phase runs.
	Duration time.Duration
	// Timeout bounds each individual RunOne call when positive.
	Timeout time.Duration
	// MeasureAllocs records heap bytes allocated per operation via
	// runtime.ReadMemStats. Intended for single-process runs; concurrent
	// background activity is included in the process-wide counter.
	MeasureAllocs bool
	// Budget is an optional latency and error threshold checked after the run.
	Budget *Budget
}

// Validate checks cfg for invalid parameters.
func (cfg RunConfig) Validate() error {
	if cfg.Concurrency < 1 {
		return fmt.Errorf("concurrency must be >= 1, got %d", cfg.Concurrency)
	}
	if cfg.Warmup < 0 {
		return fmt.Errorf("warmup must be >= 0, got %d", cfg.Warmup)
	}
	if cfg.Samples <= 0 && cfg.Duration <= 0 {
		return errors.New("either samples or duration must be positive")
	}
	if cfg.Samples < 0 {
		return fmt.Errorf("samples must be >= 0, got %d", cfg.Samples)
	}
	if cfg.Duration < 0 {
		return fmt.Errorf("duration must be >= 0, got %s", cfg.Duration)
	}
	if cfg.Timeout < 0 {
		return fmt.Errorf("timeout must be >= 0, got %s", cfg.Timeout)
	}
	return nil
}

// RunScenario executes optional Prepare, Warmup, the measured load phase, and
// optional Cleanup, then evaluates cfg.Budget. Cleanup errors are returned so
// resource leaks (such as leftover devices on a live server) are never hidden.
func RunScenario(ctx context.Context, sc Scenario, cfg RunConfig) (res ScenarioResult, retErr error) {
	if sc == nil {
		return ScenarioResult{}, errors.New("scenario is nil")
	}
	if err := cfg.Validate(); err != nil {
		return ScenarioResult{}, fmt.Errorf("scenario %s: %w", sc.Name(), err)
	}

	if p, ok := sc.(Preparer); ok {
		if err := p.Prepare(ctx); err != nil {
			return ScenarioResult{}, fmt.Errorf("prepare %s: %w", sc.Name(), err)
		}
	}
	if c, ok := sc.(Cleaner); ok {
		defer func() {
			cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
			defer cancel()
			if err := c.Cleanup(cleanCtx); err != nil {
				retErr = errors.Join(retErr, fmt.Errorf("cleanup %s: %w", sc.Name(), err))
			}
		}()
	}

	// Warm-up phase: primes TCP keep-alive connections, Postgres prepared
	// statements, and Go runtime pools. If every warm-up call fails, abort
	// early rather than running hundreds of failing requests.
	if cfg.Warmup > 0 {
		warmOK, warmErr := runWarmup(ctx, sc, cfg)
		if warmOK == 0 && warmErr != nil {
			return ScenarioResult{}, fmt.Errorf("warmup %s failed on all %d attempts: %w", sc.Name(), cfg.Warmup, warmErr)
		}
		if ctx.Err() != nil {
			return ScenarioResult{}, ctx.Err()
		}
	}

	measureCtx, cancelMeasure := context.WithCancel(ctx)
	defer cancelMeasure()
	var durationExpired atomic.Bool

	var seq atomic.Int64
	collector := NewCollector(cfg.Samples)
	perWorkerCap := 64
	if cfg.Samples > 0 {
		perWorkerCap = max(cfg.Samples/cfg.Concurrency+1, 16)
	}

	// Use a start barrier so wall-clock duration, cfg.Duration, and allocation
	// tracking exclude goroutine spawn and slice pre-allocation.
	ready := make(chan struct{}, cfg.Concurrency)
	start := make(chan struct{})
	var wg sync.WaitGroup

	for workerID := range cfg.Concurrency {
		wg.Go(func() {
			localSamples := make([]time.Duration, 0, perWorkerCap)
			localErrs := 0
			var localErrMsgs []string

			ready <- struct{}{}
			<-start

			for measureCtx.Err() == nil {
				n := seq.Add(1)
				if cfg.Samples > 0 && int(n) > cfg.Samples {
					break
				}

				opCtx := measureCtx
				var opCancel context.CancelFunc
				if cfg.Timeout > 0 {
					opCtx, opCancel = context.WithTimeout(measureCtx, cfg.Timeout)
				}
				t0 := time.Now()
				err := sc.RunOne(opCtx, workerID, n)
				elapsed := time.Since(t0)
				if opCancel != nil {
					opCancel()
				}

				// Ignore cancellation triggered by the measurement duration
				// expiring mid-request; count genuine parent cancellations or
				// per-op timeouts as errors.
				if err != nil && durationExpired.Load() && ctx.Err() == nil && errors.Is(err, context.Canceled) {
					break
				}
				if err != nil {
					localErrs++
					if len(localErrMsgs) < maxRecordedErrors && !slices.Contains(localErrMsgs, err.Error()) {
						localErrMsgs = append(localErrMsgs, err.Error())
					}
					continue
				}
				localSamples = append(localSamples, elapsed)
			}

			collector.Merge(localSamples, localErrs, localErrMsgs)
		})
	}

	for range cfg.Concurrency {
		<-ready
	}

	var stopTimer *time.Timer
	if cfg.Duration > 0 {
		stopTimer = time.AfterFunc(cfg.Duration, func() {
			durationExpired.Store(true)
			cancelMeasure()
		})
		defer stopTimer.Stop()
	}

	var memBefore, memAfter runtime.MemStats
	if cfg.MeasureAllocs {
		runtime.ReadMemStats(&memBefore)
	}

	wallStart := time.Now()
	close(start)
	wg.Wait()
	wallDuration := time.Since(wallStart)

	if ctx.Err() != nil {
		return ScenarioResult{}, ctx.Err()
	}

	var allocBytesPerOp *uint64
	if cfg.MeasureAllocs {
		runtime.ReadMemStats(&memAfter)
		totalOps := collector.TotalRequests()
		if totalOps > 0 && memAfter.TotalAlloc >= memBefore.TotalAlloc {
			v := (memAfter.TotalAlloc - memBefore.TotalAlloc) / uint64(totalOps)
			allocBytesPerOp = &v
		}
	}

	summary := collector.Summary(wallDuration, allocBytesPerOp)
	var budgetCopy *Budget
	if cfg.Budget != nil {
		b := *cfg.Budget
		budgetCopy = &b
	}
	passed, violations := EvaluateBudget(summary, budgetCopy)

	return ScenarioResult{
		Scenario:    sc.Name(),
		Description: sc.Description(),
		Concurrency: cfg.Concurrency,
		Warmup:      cfg.Warmup,
		Summary:     summary,
		Budget:      budgetCopy,
		Passed:      passed,
		Violations:  violations,
	}, nil
}

func runWarmup(ctx context.Context, sc Scenario, cfg RunConfig) (int, error) {
	workers := min(cfg.Concurrency, cfg.Warmup)
	var seq atomic.Int64
	var okCount atomic.Int64
	var firstErrMu sync.Mutex
	var firstErr error

	var wg sync.WaitGroup
	for workerID := range workers {
		wg.Go(func() {
			for {
				if ctx.Err() != nil {
					return
				}
				n := seq.Add(1)
				if int(n) > cfg.Warmup {
					return
				}
				opCtx := ctx
				var cancel context.CancelFunc
				if cfg.Timeout > 0 {
					opCtx, cancel = context.WithTimeout(ctx, cfg.Timeout)
				}
				err := sc.RunOne(opCtx, workerID, -n)
				if cancel != nil {
					cancel()
				}
				if err == nil {
					okCount.Add(1)
					continue
				}
				firstErrMu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				firstErrMu.Unlock()
			}
		})
	}
	wg.Wait()
	return int(okCount.Load()), firstErr
}

// NewHTTPClient returns an http.Client tuned for keep-alive reuse under
// concurrent load so latency reflects server processing rather than TCP
// handshake churn.
func NewHTTPClient(concurrency int, timeout time.Duration) *http.Client {
	poolSize := max(64, concurrency*2)
	tr := &http.Transport{
		MaxIdleConns:        poolSize,
		MaxIdleConnsPerHost: poolSize,
		IdleConnTimeout:     90 * time.Second,
		ForceAttemptHTTP2:   false,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}
}
