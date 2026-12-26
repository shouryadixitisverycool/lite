package perf

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/httpapi"
	"github.com/shouryadixitisverycool/lite/server/internal/live"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

// BaselineScenarioNames run against a small embedded server with 5 empty
// accounts.
var BaselineScenarioNames = []string{
	"healthz",
	"meta",
	"readyz",
	"auth-me",
	"auth-devices",
	"auth-login",
}

// SyncScenarioNames run against an embedded server seeded with the 3-year,
// 50,000-set dataset.
var SyncScenarioNames = []string{
	"sync-pull-fast",
	"sync-pull-workout",
	"sync-pull-first-sync",
	"sync-push-set",
	"sync-push-import",
	"live-ws-fanout",
}

// ScenarioNames lists every built-in scenario in execution order.
var ScenarioNames = append(append([]string(nil), BaselineScenarioNames...), SyncScenarioNames...)

// IsSyncScenario reports whether name needs the seeded 50k-set server.
func IsSyncScenario(name string) bool {
	return slices.Contains(SyncScenarioNames, name)
}

// SetProtocolHeader adds X-Lite-Protocol to req when the route needs it:
// every /v1/* path except /v1/meta.
func SetProtocolHeader(req *http.Request) {
	p := req.URL.Path
	if strings.HasPrefix(p, "/v1/") && p != "/v1/meta" {
		req.Header.Set(httpapi.ProtocolHeader, protocolHeaderValue)
	}
}

var protocolHeaderValue = strconv.Itoa(version.ProtocolVersion)

// SeededAccount holds credentials and bearer tokens created for load scenarios.
type SeededAccount struct {
	Username string
	Password string
	Tokens   []string
}

// EmbeddedOptions configures StartEmbeddedServer.
type EmbeddedOptions struct {
	// Users is the number of test accounts to seed (default 5).
	Users int
	// DevicesPerUser is how many signed-in devices each user gets (default 2).
	DevicesPerUser int
	// Now overrides the rate-limit clock in httpapi. Defaults to time.Now.
	Now func() time.Time
	// Dataset, when set, bulk-loads this dataset with SeedDataset instead of
	// registering empty bench_user_NN accounts. Users then match
	// Dataset.Users and share one password.
	Dataset *Dataset
	// LiveCoalesceWindow overrides the live hub's per-owner nudge coalescing
	// window. Zero keeps the production default (1 s).
	LiveCoalesceWindow time.Duration
}

// EmbeddedServer runs a real httpapi listener backed by PostgreSQL for local
// and CI performance tests.
type EmbeddedServer struct {
	BaseURL  string
	Accounts []SeededAccount
	Pool     *pgxpool.Pool
	// Sync and Live are the services behind /v1/sync/* and /v1/live, for
	// benchmarks that call them directly.
	Sync *syncsvc.Service
	Live *live.Hub
	// Users is set when EmbeddedOptions.Dataset was used.
	Users     []SeededUser
	SeedStats SeedStats

	srv      *http.Server
	ln       net.Listener
	serveErr chan error
	ownsPool bool
	adminURL string
	dbName   string
}

// StartEmbeddedServer creates a fresh ephemeral PostgreSQL database from
// adminDatabaseURL, runs migrations, starts a local TCP server on 127.0.0.1:0,
// and seeds accounts. Call Close to stop the server and drop the temp database.
func StartEmbeddedServer(ctx context.Context, adminDatabaseURL string, opts EmbeddedOptions) (*EmbeddedServer, error) {
	u, err := url.Parse(adminDatabaseURL)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
		return nil, errors.New("database URL must be a valid postgres:// or postgresql:// URL")
	}

	adminCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	admin, err := pgx.Connect(adminCtx, adminDatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("connect admin database: %w", err)
	}
	var b [6]byte
	_, _ = rand.Read(b[:])
	dbName := "lite_bench_" + hex.EncodeToString(b[:])
	if _, err := admin.Exec(adminCtx, "CREATE DATABASE "+dbName); err != nil {
		_ = admin.Close(adminCtx)
		return nil, fmt.Errorf("create benchmark database %s: %w", dbName, err)
	}
	_ = admin.Close(adminCtx)

	// Replace the database name and strip any query parameters that pgx could
	// use to override the URL path, then verify current_database() after open.
	u.Path = "/" + dbName
	q := u.Query()
	q.Del("database")
	q.Del("dbname")
	u.RawQuery = q.Encode()
	benchURL := u.String()
	poolCfg, err := pgxpool.ParseConfig(benchURL)
	if err != nil {
		return nil, errors.Join(fmt.Errorf("parse benchmark database url: %w", err), dropBenchDB(adminDatabaseURL, dbName))
	}
	if poolCfg.ConnConfig.Database != dbName {
		return nil, errors.Join(fmt.Errorf("benchmark database URL resolved to %q instead of %q", poolCfg.ConnConfig.Database, dbName), dropBenchDB(adminDatabaseURL, dbName))
	}
	discardLog := slog.New(slog.DiscardHandler)

	openCtx, openCancel := context.WithTimeout(ctx, 30*time.Second)
	pool, err := db.Open(openCtx, benchURL, discardLog)
	openCancel()
	if err != nil {
		return nil, errors.Join(fmt.Errorf("open benchmark pool: %w", err), dropBenchDB(adminDatabaseURL, dbName))
	}

	var activeDB string
	if err := pool.QueryRow(ctx, "SELECT current_database()").Scan(&activeDB); err != nil {
		pool.Close()
		return nil, errors.Join(fmt.Errorf("verify benchmark database: %w", err), dropBenchDB(adminDatabaseURL, dbName))
	}
	if activeDB != dbName {
		pool.Close()
		return nil, errors.Join(fmt.Errorf("connected to database %q, expected ephemeral %q", activeDB, dbName), dropBenchDB(adminDatabaseURL, dbName))
	}

	es, err := StartEmbeddedServerWithPool(ctx, pool, opts)
	if err != nil {
		pool.Close()
		return nil, errors.Join(err, dropBenchDB(adminDatabaseURL, dbName))
	}
	es.ownsPool = true
	es.adminURL = adminDatabaseURL
	es.dbName = dbName
	return es, nil
}

// StartEmbeddedServerWithPool migrates pool, starts a local httpapi listener
// on 127.0.0.1:0, and seeds accounts. The caller remains responsible for
// closing pool.
func StartEmbeddedServerWithPool(ctx context.Context, pool *pgxpool.Pool, opts EmbeddedOptions) (*EmbeddedServer, error) {
	if opts.Users <= 0 {
		opts.Users = 5
	}
	if opts.DevicesPerUser <= 0 {
		opts.DevicesPerUser = 2
	}

	discardLog := slog.New(slog.DiscardHandler)
	if err := db.Migrate(ctx, pool, discardLog); err != nil {
		return nil, fmt.Errorf("migrate benchmark database: %w", err)
	}
	acc, err := accounts.New(ctx, pool)
	if err != nil {
		return nil, fmt.Errorf("init accounts service: %w", err)
	}

	var seeded []SeededAccount
	var users []SeededUser
	var seedStats SeedStats
	if opts.Dataset != nil {
		users, seedStats, err = seedDatasetAccounts(ctx, pool, acc, opts.Dataset, opts.DevicesPerUser)
		if err != nil {
			return nil, err
		}
		for _, u := range users {
			seeded = append(seeded, SeededAccount{Username: u.Username, Password: datasetPassword, Tokens: u.Tokens})
		}
	} else {
		seeded, err = seedEmptyAccounts(ctx, acc, opts.Users, opts.DevicesPerUser)
		if err != nil {
			return nil, err
		}
	}

	// Same wiring as internal/app: the hub loads the friend graph once, and
	// sync notifies it after each committed push.
	hub := live.New(discardLog, live.Options{CoalesceWindow: opts.LiveCoalesceWindow})
	if err := hub.LoadFriends(ctx, pool); err != nil {
		return nil, fmt.Errorf("load friendships: %w", err)
	}
	syncService := syncsvc.New(pool, syncsvc.Options{Notifier: hub})

	// Trust loopback so embedded login benchmarks can supply distinct
	// X-Forwarded-For client IPs and measure argon2id semaphore contention
	// without tripping per-IP rate limits.
	api := httpapi.New(discardLog, pool, httpapi.Options{
		Accounts: acc,
		Sync:     syncService,
		Live:     hub,
		TrustedProxies: []netip.Prefix{
			netip.MustParsePrefix("127.0.0.1/32"),
			netip.MustParsePrefix("::1/128"),
		},
		Now: opts.Now,
	})

	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen embedded server: %w", err)
	}
	srv := &http.Server{
		Handler:           api.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	serveErr := make(chan error, 1)
	go func() {
		err := srv.Serve(ln)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
		close(serveErr)
	}()

	return &EmbeddedServer{
		BaseURL:   "http://" + ln.Addr().String(),
		Accounts:  seeded,
		Pool:      pool,
		Sync:      syncService,
		Live:      hub,
		Users:     users,
		SeedStats: seedStats,
		srv:       srv,
		ln:        ln,
		serveErr:  serveErr,
	}, nil
}

// datasetPassword is the shared password of every dataset-seeded user.
const datasetPassword = "bench-dataset-correct-horse" //nolint:gosec // G101: password of throwaway benchmark accounts

func seedEmptyAccounts(ctx context.Context, acc *accounts.Service, users, devicesPerUser int) ([]SeededAccount, error) {
	// Seed accounts directly through accounts.Service so passwords and bearer
	// tokens match production format without triggering HTTP register rate limits.
	seeded := make([]SeededAccount, 0, users)
	for i := range users {
		code, _, err := acc.CreateInvite(ctx, nil, false)
		if err != nil {
			return nil, fmt.Errorf("create seed invite %d: %w", i, err)
		}
		username := fmt.Sprintf("bench_user_%02d", i+1)
		password := fmt.Sprintf("bench-pass-%02d-correct-horse", i+1)
		sess, _, err := acc.Register(ctx, code, username, password, accounts.DeviceInfo{
			Name:     "Bench Phone",
			Platform: "android",
		})
		if err != nil {
			return nil, fmt.Errorf("seed user %s: %w", username, err)
		}
		tokens := []string{sess.Token}
		for d := 1; d < devicesPerUser; d++ {
			devSess, err := acc.Login(ctx, username, password, accounts.DeviceInfo{
				Name:     fmt.Sprintf("Bench Device %d", d+1),
				Platform: "ios",
			})
			if err != nil {
				return nil, fmt.Errorf("seed device %d for %s: %w", d+1, username, err)
			}
			tokens = append(tokens, devSess.Token)
		}
		seeded = append(seeded, SeededAccount{
			Username: username,
			Password: password,
			Tokens:   tokens,
		})
	}
	return seeded, nil
}

// seedDatasetAccounts registers one throwaway account to get a real argon2id
// hash for datasetPassword, removes it, and bulk-loads ds with that hash.
func seedDatasetAccounts(ctx context.Context, pool *pgxpool.Pool, acc *accounts.Service, ds *Dataset, devicesPerUser int) ([]SeededUser, SeedStats, error) {
	code, _, err := acc.CreateInvite(ctx, nil, false)
	if err != nil {
		return nil, SeedStats{}, fmt.Errorf("create template invite: %w", err)
	}
	sess, _, err := acc.Register(ctx, code, "bench_hash_template", datasetPassword, accounts.DeviceInfo{Name: "template", Platform: "other"})
	if err != nil {
		return nil, SeedStats{}, fmt.Errorf("register template user: %w", err)
	}
	var hash string
	if err := pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, sess.User.ID).Scan(&hash); err != nil {
		return nil, SeedStats{}, fmt.Errorf("read template hash: %w", err)
	}
	// server_invites.used_by is ON DELETE SET NULL and devices cascade; the
	// sync bootstrap rows don't, so remove them first.
	for _, q := range []string{
		`DELETE FROM profiles WHERE user_id = $1`,
		`DELETE FROM sync_state WHERE user_id = $1`,
		`DELETE FROM users WHERE id = $1`,
	} {
		if _, err := pool.Exec(ctx, q, sess.User.ID); err != nil {
			return nil, SeedStats{}, fmt.Errorf("remove template user: %w", err)
		}
	}
	users, stats, err := SeedDataset(ctx, pool, ds, SeedOptions{PasswordHash: hash, DevicesPerUser: devicesPerUser})
	if err != nil {
		return nil, SeedStats{}, fmt.Errorf("seed dataset: %w", err)
	}
	return users, stats, nil
}

// AllTokens flattens all seeded bearer tokens across users.
func (e *EmbeddedServer) AllTokens() []string {
	var out []string
	for _, a := range e.Accounts {
		out = append(out, a.Tokens...)
	}
	return out
}

// Close shuts down the embedded HTTP listener and drops the ephemeral database
// if StartEmbeddedServer created it.
func (e *EmbeddedServer) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// http.Server.Shutdown doesn't wait for hijacked WebSockets, so stop the
	// hub alongside it, as internal/app does.
	var hubWG sync.WaitGroup
	hubWG.Go(func() { e.Live.Shutdown(ctx) })
	err := e.srv.Shutdown(ctx)
	if err != nil {
		_ = e.srv.Close()
	}
	hubWG.Wait()
	serveErr := <-e.serveErr
	err = errors.Join(err, serveErr)
	if e.ownsPool {
		e.Pool.Close()
		err = errors.Join(err, dropBenchDB(e.adminURL, e.dbName))
	}
	return err
}

func dropBenchDB(adminURL, dbName string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		return fmt.Errorf("connect admin database to drop %s: %w", dbName, err)
	}
	defer func() { _ = conn.Close(ctx) }()
	if _, err := conn.Exec(ctx, "DROP DATABASE IF EXISTS "+dbName+" WITH (FORCE)"); err != nil {
		return fmt.Errorf("drop benchmark database %s: %w", dbName, err)
	}
	return nil
}

// RedactURL strips embedded credentials from a URL before printing it in reports.
func RedactURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User == nil {
		return raw
	}
	u.User = url.User("redacted")
	return u.String()
}

// NewHTTPGetScenario returns a Scenario that sends GET requests to baseURL+path
// and expects wantStatus. If tokens is non-empty, each operation attaches a
// rotating Authorization: Bearer header.
func NewHTTPGetScenario(name, desc string, client *http.Client, baseURL, path string, tokens []string, wantStatus int) Scenario {
	endpoint := strings.TrimRight(baseURL, "/") + path
	toks := append([]string(nil), tokens...)
	return FuncScenario{
		ScenarioName: name,
		ScenarioDesc: desc,
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
			if err != nil {
				return err
			}
			SetProtocolHeader(req)
			if len(toks) > 0 {
				idx := int(absInt64(seq)) % len(toks)
				req.Header.Set("Authorization", "Bearer "+toks[idx])
			}
			resp, err := client.Do(req)
			if err != nil {
				return err
			}
			defer func() { _ = resp.Body.Close() }()
			return checkAndDrain(resp, wantStatus)
		},
	}
}

// LoginCredentials pairs a username and password for POST /v1/login scenarios.
type LoginCredentials struct {
	Username string
	Password string
}

// LoginScenarioOptions configures NewLoginScenario.
type LoginScenarioOptions struct {
	// RotateXFF sends distinct RFC 5737 client IPs in X-Forwarded-For. Enable
	// in embedded mode where loopback is a trusted proxy.
	RotateXFF bool
	// CleanupTokens revokes every device created during the scenario via
	// POST /v1/logout after measurement completes. Enable against live servers
	// so benchmark runs do not leave orphan devices behind.
	CleanupTokens bool
}

// NewLoginScenario measures POST /v1/login (argon2id semaphore contention + DB
// device insert) across creds.
func NewLoginScenario(client *http.Client, baseURL string, creds []LoginCredentials, opts LoginScenarioOptions) Scenario {
	endpoint := strings.TrimRight(baseURL, "/") + "/v1/login"
	logoutURL := strings.TrimRight(baseURL, "/") + "/v1/logout"
	payloads := make([][]byte, len(creds))
	for i, c := range creds {
		body, _ := json.Marshal(map[string]any{
			"username": c.Username,
			"password": c.Password,
			"device": map[string]string{
				"name":     "lite-bench",
				"platform": "other",
			},
		})
		payloads[i] = body
	}

	var mu sync.Mutex
	var createdTokens []string

	return FuncScenario{
		ScenarioName: "auth-login",
		ScenarioDesc: "POST /v1/login argon2id (19 MiB, t=2, sem=2) under contention",
		RunFn: func(ctx context.Context, _ int, seq int64) error {
			if len(payloads) == 0 {
				return errors.New("no login credentials configured")
			}
			n := absInt64(seq)
			body := payloads[int(n)%len(payloads)]
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
			if err != nil {
				return err
			}
			req.Header.Set("Content-Type", "application/json")
			SetProtocolHeader(req)
			if opts.RotateXFF {
				// RFC 5737 TEST-NET-2 addresses so per-IP rate limiting does
				// not interfere with measuring argon2id semaphore latency.
				// Use separate octet ranges for warm-up (seq < 0) and measured
				// requests so they do not share rate-limit buckets.
				baseOctet3 := 100
				if seq < 0 {
					baseOctet3 = 150
				}
				octet3 := baseOctet3 + int((n/250)%50)
				octet4 := 1 + int(n%250)
				req.Header.Set("X-Forwarded-For", fmt.Sprintf("198.51.%d.%d", octet3, octet4))
			}

			resp, err := client.Do(req)
			if err != nil {
				return err
			}
			defer func() { _ = resp.Body.Close() }()

			if resp.StatusCode != http.StatusOK {
				snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
				_, _ = io.Copy(io.Discard, resp.Body)
				return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
			}

			var parsed struct {
				Token string `json:"token"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				return fmt.Errorf("decode login response: %w", err)
			}
			if parsed.Token == "" {
				_, _ = io.Copy(io.Discard, resp.Body)
				return errors.New("login response missing token")
			}
			if opts.CleanupTokens {
				mu.Lock()
				createdTokens = append(createdTokens, parsed.Token)
				mu.Unlock()
			}
			if _, err := io.Copy(io.Discard, resp.Body); err != nil {
				return fmt.Errorf("drain login response: %w", err)
			}
			return nil
		},
		CleanupFn: func(ctx context.Context) error {
			if !opts.CleanupTokens {
				return nil
			}
			mu.Lock()
			toks := append([]string(nil), createdTokens...)
			createdTokens = nil
			mu.Unlock()

			var errs []error
			for _, tok := range toks {
				req, err := http.NewRequestWithContext(ctx, http.MethodPost, logoutURL, nil)
				if err != nil {
					errs = append(errs, fmt.Errorf("build logout request: %w", err))
					continue
				}
				req.Header.Set("Authorization", "Bearer "+tok)
				SetProtocolHeader(req)
				resp, err := client.Do(req)
				if err != nil {
					errs = append(errs, fmt.Errorf("logout created device: %w", err))
					continue
				}
				if resp.StatusCode != http.StatusNoContent {
					snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
					errs = append(errs, fmt.Errorf("logout returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet))))
				}
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
			return errors.Join(errs...)
		},
	}
}

func checkAndDrain(resp *http.Response, wantStatus int) error {
	if resp.StatusCode != wantStatus {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		_, _ = io.Copy(io.Discard, resp.Body)
		return fmt.Errorf("HTTP %d (want %d): %s", resp.StatusCode, wantStatus, strings.TrimSpace(string(snippet)))
	}
	_, err := io.Copy(io.Discard, resp.Body)
	return err
}

func absInt64(n int64) int64 {
	if n < 0 {
		return -n
	}
	return n
}
