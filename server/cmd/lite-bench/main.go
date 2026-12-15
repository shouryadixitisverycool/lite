// Command lite-bench runs HTTP load scenarios against lite-server (either an
// embedded server backed by LITE_TEST_DATABASE_URL or a live --base-url),
// prints a Markdown latency summary, optionally writes JSON, and enforces p95
// performance budgets.
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
	"github.com/shouryadixitisverycool/lite/server/internal/perf"
)

type budgetOverrides map[string]time.Duration

func (b *budgetOverrides) String() string {
	if b == nil || len(*b) == 0 {
		return ""
	}
	parts := make([]string, 0, len(*b))
	for k, v := range *b {
		parts = append(parts, fmt.Sprintf("%s=%s", k, v))
	}
	slices.Sort(parts)
	return strings.Join(parts, ",")
}

func (b *budgetOverrides) Set(val string) error {
	name, durStr, ok := strings.Cut(val, "=")
	name = strings.TrimSpace(name)
	durStr = strings.TrimSpace(durStr)
	if !ok || name == "" || durStr == "" {
		return fmt.Errorf("want scenario=duration (e.g. auth-me=12ms), got %q", val)
	}
	d, err := time.ParseDuration(durStr)
	if err != nil {
		return fmt.Errorf("parse duration for %q: %w", name, err)
	}
	if d <= 0 {
		return fmt.Errorf("budget for %q must be positive, got %s", name, d)
	}
	if *b == nil {
		*b = make(map[string]time.Duration)
	}
	(*b)[name] = d
	return nil
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) (exitCode int) {
	fs := flag.NewFlagSet("lite-bench", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)

	baseURL := fs.String("base-url", "", "Live lite-server base URL (e.g. http://localhost:8080). Omit to run an embedded server against --database-url.")
	databaseURL := fs.String("database-url", "", "PostgreSQL URL for embedded mode (falls back to $LITE_TEST_DATABASE_URL).")
	scenariosFlag := fs.String("scenarios", "", "Comma-separated scenarios to run (default: all applicable). Available: "+strings.Join(perf.ScenarioNames, ","))
	profileFlag := fs.String("profile", string(perf.ProfileCI), "Budget profile: ci or target (alias: pi).")
	budgetScale := fs.Float64("budget-scale", 1.0, "Multiplier applied to profile p95 budgets.")
	var overrides budgetOverrides
	fs.Var(&overrides, "budget", "Override a scenario p95 budget as name=duration (repeatable, e.g. --budget auth-me=15ms).")

	concurrency := fs.Int("concurrency", 8, "Concurrent workers for fast HTTP scenarios.")
	samples := fs.Int("samples", 400, "Measured requests per fast scenario (ignored if --duration is set and --samples is 0).")
	warmup := fs.Int("warmup", 40, "Warm-up requests per fast scenario.")
	duration := fs.Duration("duration", 0, "Optional measurement duration per fast scenario (caps --samples when both are set).")
	timeout := fs.Duration("timeout", 10*time.Second, "Per-request timeout.")

	syncConcurrency := fs.Int("sync-concurrency", 4, "Concurrent workers for 50k-set sync scenarios (live-ws-fanout always runs with 1).")
	heavySamples := fs.Int("heavy-samples", 60, "Measured requests for sync-pull-first-sync and sync-push-import.")
	heavyWarmup := fs.Int("heavy-warmup", 5, "Warm-up requests for sync-pull-first-sync and sync-push-import.")

	loginConcurrency := fs.Int("login-concurrency", 4, "Concurrent workers for auth-login.")
	loginSamples := fs.Int("login-samples", 0, "Measured requests for auth-login (defaults to 40 embedded, 6 live).")
	loginWarmup := fs.Int("login-warmup", 2, "Warm-up requests for auth-login.")

	token := fs.String("token", "", "Bearer token for live --base-url auth scenarios (falls back to $LITE_BENCH_TOKEN).")
	username := fs.String("username", "", "Username for live --base-url auth-login (falls back to $LITE_BENCH_USERNAME).")
	password := fs.String("password", "", "Password for live --base-url auth-login (falls back to $LITE_BENCH_PASSWORD).")

	jsonOut := fs.String("json-out", "", "Optional file path for structured JSON report output.")
	markdownOut := fs.String("markdown-out", "", "Optional file path for Markdown summary table output.")
	enforceBudget := fs.Bool("enforce-budget", false, "Exit non-zero if any scenario violates its p95 or error budget.")
	listOnly := fs.Bool("list", false, "Print scenarios and budgets for the selected profile and exit.")

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	// Resolve sensitive environment fallbacks after flag parsing so --help and
	// usage errors never print credentials or database passwords.
	if *databaseURL == "" {
		*databaseURL = os.Getenv(dbtest.EnvVar)
	}
	if *token == "" {
		*token = os.Getenv("LITE_BENCH_TOKEN")
	}
	if *username == "" {
		*username = os.Getenv("LITE_BENCH_USERNAME")
	}
	if *password == "" {
		*password = os.Getenv("LITE_BENCH_PASSWORD")
	}

	profile, err := perf.ParseProfile(*profileFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 2
	}
	budgets := perf.DefaultBudgets(profile)
	if err := perf.ApplyBudgetScale(budgets, *budgetScale); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 2
	}
	if err := perf.ApplyBudgetOverrides(budgets, overrides); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 2
	}

	if *listOnly {
		printScenarioList(profile, budgets)
		return 0
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	embeddedMode := strings.TrimSpace(*baseURL) == ""
	selected, err := selectScenarios(*scenariosFlag, embeddedMode, *token != "", *username != "" && *password != "")
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		return 2
	}

	effLoginSamples := *loginSamples
	if effLoginSamples <= 0 {
		if embeddedMode {
			effLoginSamples = 40
		} else {
			effLoginSamples = 6
		}
	}
	effLoginWarmup := *loginWarmup
	if !embeddedMode && *loginWarmup == 2 {
		// Keep live login total (warmup + samples <= 8) safely under the 10/min
		// per-IP rate limit by default.
		effLoginWarmup = 1
	}

	var baselineSel, syncSel []string
	for _, name := range selected {
		if perf.IsSyncScenario(name) {
			syncSel = append(syncSel, name)
		} else {
			baselineSel = append(baselineSel, name)
		}
	}

	var targetLabel string
	var activeBaseURL string
	var tokens []string
	var loginCreds []perf.LoginCredentials

	// closeFailed survives the explicit `return 0` at the end of run; a
	// deferred close can also set exitCode directly, an inline one can't.
	closeFailed := false
	closeEmbedded := func(es *perf.EmbeddedServer) {
		if closeErr := es.Close(); closeErr != nil {
			fmt.Fprintf(os.Stderr, "error: close embedded server: %v\n", closeErr)
			closeFailed = true
			if exitCode == 0 {
				exitCode = 1
			}
		}
	}

	if embeddedMode {
		if strings.TrimSpace(*databaseURL) == "" {
			fmt.Fprintf(os.Stderr, "error: embedded mode requires --database-url or %s (or pass --base-url for a live server)\n", dbtest.EnvVar)
			return 2
		}
		switch {
		case len(syncSel) == 0:
			targetLabel = "embedded"
		case len(baselineSel) == 0:
			targetLabel = "embedded (3-year 50k-set dataset)"
		default:
			targetLabel = "embedded (baseline + 3-year 50k-set dataset)"
		}
	} else {
		activeBaseURL = strings.TrimSpace(*baseURL)
		targetLabel = perf.RedactURL(activeBaseURL)
		if *token != "" {
			tokens = []string{*token}
		}
		if *username != "" && *password != "" {
			loginCreds = []perf.LoginCredentials{{Username: *username, Password: *password}}
		}
	}

	client := perf.NewHTTPClient(max(*concurrency, *loginConcurrency, *syncConcurrency), *timeout)
	defer client.CloseIdleConnections()

	runOne := func(sc perf.Scenario, cfg perf.RunConfig) (perf.ScenarioResult, error) {
		if b, ok := budgets[sc.Name()]; ok {
			cfg.Budget = &b
		}
		return perf.RunScenario(ctx, sc, cfg)
	}
	fastCfg := perf.RunConfig{
		Concurrency: *concurrency,
		Warmup:      *warmup,
		Samples:     *samples,
		Duration:    *duration,
		Timeout:     *timeout,
	}

	results := make([]perf.ScenarioResult, 0, len(selected))

	if len(baselineSel) > 0 {
		var baseline *perf.EmbeddedServer
		if embeddedMode {
			// Seed enough users so each user stays under the 10-attempt login burst
			// even when --login-samples is raised.
			usersNeeded := 5
			if slices.Contains(baselineSel, "auth-login") {
				totalLoginOps := effLoginWarmup + effLoginSamples
				usersNeeded = max(usersNeeded, (totalLoginOps+7)/8)
			}
			var err error
			baseline, err = perf.StartEmbeddedServer(ctx, *databaseURL, perf.EmbeddedOptions{
				Users:          usersNeeded,
				DevicesPerUser: 2,
			})
			if err != nil {
				fmt.Fprintf(os.Stderr, "error: start embedded server: %v\n", err)
				return 1
			}
			activeBaseURL = baseline.BaseURL
			tokens = baseline.AllTokens()
			for _, a := range baseline.Accounts {
				loginCreds = append(loginCreds, perf.LoginCredentials{
					Username: a.Username,
					Password: a.Password,
				})
			}
		}

		scenarioMap := map[string]perf.Scenario{
			"healthz":      perf.NewHTTPGetScenario("healthz", budgets["healthz"].Description, client, activeBaseURL, "/healthz", nil, http.StatusOK),
			"meta":         perf.NewHTTPGetScenario("meta", budgets["meta"].Description, client, activeBaseURL, "/v1/meta", nil, http.StatusOK),
			"readyz":       perf.NewHTTPGetScenario("readyz", budgets["readyz"].Description, client, activeBaseURL, "/readyz", nil, http.StatusOK),
			"auth-me":      perf.NewHTTPGetScenario("auth-me", budgets["auth-me"].Description, client, activeBaseURL, "/v1/me", tokens, http.StatusOK),
			"auth-devices": perf.NewHTTPGetScenario("auth-devices", budgets["auth-devices"].Description, client, activeBaseURL, "/v1/devices", tokens, http.StatusOK),
			"auth-login": perf.NewLoginScenario(client, activeBaseURL, loginCreds, perf.LoginScenarioOptions{
				RotateXFF:     embeddedMode,
				CleanupTokens: !embeddedMode,
			}),
		}
		for _, name := range baselineSel {
			cfg := fastCfg
			if name == "auth-login" {
				cfg.Concurrency = *loginConcurrency
				cfg.Warmup = effLoginWarmup
				cfg.Samples = effLoginSamples
				cfg.Duration = 0
			}
			res, err := runOne(scenarioMap[name], cfg)
			if err != nil {
				fmt.Fprintf(os.Stderr, "error: run scenario %s: %v\n", name, err)
				if baseline != nil {
					closeEmbedded(baseline)
				}
				return 1
			}
			results = append(results, res)
		}
		// Drop the baseline database before seeding the 50k-set one so the
		// two never hold connections and memory at the same time.
		if baseline != nil {
			client.CloseIdleConnections()
			closeEmbedded(baseline)
		}
	}

	if len(syncSel) > 0 {
		ds := perf.GenerateDataset(perf.DefaultDatasetConfig())
		syncServer, err := perf.StartEmbeddedServer(ctx, *databaseURL, perf.EmbeddedOptions{
			Dataset:        ds,
			DevicesPerUser: 2,
			// Production coalesces nudges per owner to one per second. That
			// is deliberate delay, not latency, so shrink it here or every
			// fan-out sample after the first would wait out the window.
			LiveCoalesceWindow: time.Millisecond,
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: start seeded embedded server: %v\n", err)
			return 1
		}
		defer closeEmbedded(syncServer)
		fmt.Fprintf(os.Stderr, "seeded 3-year dataset in %s: %s\n", syncServer.SeedStats.Duration.Round(time.Millisecond), formatSeedRows(syncServer.SeedStats))

		fixture, err := perf.NewSyncFixture(ctx, syncServer, ds, client)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: prepare sync fixture: %v\n", err)
			return 1
		}
		syncCfg := fastCfg
		syncCfg.Concurrency = *syncConcurrency
		heavyCfg := syncCfg
		heavyCfg.Samples = *heavySamples
		heavyCfg.Warmup = *heavyWarmup
		heavyCfg.Duration = 0
		liveCfg := syncCfg
		liveCfg.Concurrency = 1

		type entry struct {
			sc  perf.Scenario
			cfg perf.RunConfig
		}
		syncMap := map[string]entry{
			"sync-pull-fast":       {fixture.SyncPullFastScenario(budgets["sync-pull-fast"].Description), syncCfg},
			"sync-pull-workout":    {fixture.SyncPullWorkoutScenario(budgets["sync-pull-workout"].Description), syncCfg},
			"sync-pull-first-sync": {fixture.SyncPullFirstSyncScenario(budgets["sync-pull-first-sync"].Description), heavyCfg},
			"sync-push-set":        {fixture.SyncPushSetScenario(budgets["sync-push-set"].Description), syncCfg},
			"sync-push-import":     {fixture.SyncPushImportScenario(budgets["sync-push-import"].Description), heavyCfg},
			"live-ws-fanout":       {fixture.LiveFanoutScenario(budgets["live-ws-fanout"].Description), liveCfg},
		}
		for _, name := range syncSel {
			e := syncMap[name]
			res, err := runOne(e.sc, e.cfg)
			if err != nil {
				fmt.Fprintf(os.Stderr, "error: run scenario %s: %v\n", name, err)
				return 1
			}
			results = append(results, res)
		}
	}

	report := perf.NewReport(profile, targetLabel, results)
	md := perf.FormatMarkdown(report)
	fmt.Print(md)

	if *markdownOut != "" {
		if err := os.WriteFile(*markdownOut, []byte(md), 0o600); err != nil {
			fmt.Fprintf(os.Stderr, "error: write markdown report: %v\n", err)
			return 1
		}
	}
	if *jsonOut != "" {
		var buf bytes.Buffer
		if err := perf.WriteJSON(&buf, report); err != nil {
			fmt.Fprintf(os.Stderr, "error: encode json report: %v\n", err)
			return 1
		}
		if err := os.WriteFile(*jsonOut, buf.Bytes(), 0o600); err != nil {
			fmt.Fprintf(os.Stderr, "error: write json report: %v\n", err)
			return 1
		}
	}

	if *enforceBudget && !report.Passed {
		return 1
	}
	if closeFailed {
		return 1
	}
	return 0
}

func selectScenarios(flagVal string, embedded, hasToken, hasCreds bool) ([]string, error) {
	if strings.TrimSpace(flagVal) == "" {
		if embedded {
			return append([]string(nil), perf.ScenarioNames...), nil
		}
		// Sync scenarios need the seeded dataset, so live runs skip them.
		out := []string{"healthz", "meta", "readyz"}
		if hasToken {
			out = append(out, "auth-me", "auth-devices")
		}
		if hasCreds {
			out = append(out, "auth-login")
		}
		return out, nil
	}

	var out []string
	for _, raw := range strings.Split(flagVal, ",") {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		if !slices.Contains(perf.ScenarioNames, name) {
			return nil, fmt.Errorf("unknown scenario %q (available: %s)", name, strings.Join(perf.ScenarioNames, ", "))
		}
		if !embedded {
			if perf.IsSyncScenario(name) {
				return nil, fmt.Errorf("scenario %q needs the seeded 50k-set database and only runs in embedded mode", name)
			}
			if (name == "auth-me" || name == "auth-devices") && !hasToken {
				return nil, fmt.Errorf("scenario %q requires --token or LITE_BENCH_TOKEN against a live --base-url", name)
			}
			if name == "auth-login" && !hasCreds {
				return nil, fmt.Errorf("scenario %q requires --username and --password against a live --base-url", name)
			}
		}
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no scenarios selected")
	}
	return out, nil
}

func printScenarioList(profile perf.BudgetProfile, budgets map[string]perf.Budget) {
	fmt.Printf("Profile: %s\n", profile)
	groups := []struct {
		title string
		names []string
	}{
		{"Baseline scenarios (5 empty accounts):", perf.BaselineScenarioNames},
		{"Sync and live scenarios (embedded only, 3-year 50k-set dataset):", perf.SyncScenarioNames},
	}
	for _, g := range groups {
		fmt.Printf("\n%s\n", g.title)
		for _, name := range g.names {
			b := budgets[name]
			fmt.Printf("  %-22s max_p95=%-8s target_p95=%-8s %s\n",
				name, perf.FormatDuration(b.MaxP95), perf.FormatDuration(b.TargetP95), b.Description)
		}
	}
}

func formatSeedRows(st perf.SeedStats) string {
	keys := make([]string, 0, len(st.Rows))
	for k := range st.Rows {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = fmt.Sprintf("%s=%d", k, st.Rows[k])
	}
	return strings.Join(parts, " ")
}
