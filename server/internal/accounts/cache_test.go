package accounts

import (
	"context"
	"crypto/sha256"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
)

type queryTracer struct {
	queries atomic.Int64

	mu       sync.Mutex
	onEndSQL string
	onEndFn  func()
}

func (q *queryTracer) Reset() {
	q.queries.Store(0)
}

func (q *queryTracer) Count() int64 {
	return q.queries.Load()
}

func (q *queryTracer) SetOnQueryEnd(substr string, fn func()) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.onEndSQL = substr
	q.onEndFn = fn
}

type tracedSQLKey struct{}

func (q *queryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	q.queries.Add(1)
	return context.WithValue(ctx, tracedSQLKey{}, d.SQL)
}

func (q *queryTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	sql, _ := ctx.Value(tracedSQLKey{}).(string)
	q.mu.Lock()
	sub := q.onEndSQL
	fn := q.onEndFn
	if sub != "" && fn != nil && strings.Contains(sql, sub) {
		// One-shot hook so subsequent queries don't block.
		q.onEndSQL = ""
		q.onEndFn = nil
		q.mu.Unlock()
		fn()
		return
	}
	q.mu.Unlock()
}

func newTracedAccountService(t *testing.T) (*Service, *pgxpool.Pool, *queryTracer, *atomic.Int64) {
	t.Helper()
	t.Parallel()
	connURL := dbtest.NewDatabase(t)
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)

	base, err := db.Open(ctx, connURL, log)
	if err != nil {
		t.Fatal(err)
	}
	cfg := base.Config()
	base.Close()

	tracer := &queryTracer{}
	cfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	if err := db.Migrate(ctx, pool, log); err != nil {
		t.Fatal(err)
	}
	svc, err := New(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}

	var clock atomic.Int64
	clock.Store(time.Now().UnixNano())
	svc.now = func() time.Time { return time.Unix(0, clock.Load()) }
	return svc, pool, tracer, &clock
}

func registerTestUser(t *testing.T, svc *Service, username string) Session {
	t.Helper()
	ctx := context.Background()
	code, _, err := svc.CreateInvite(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	sess, _, err := svc.Register(ctx, code, username, "correct horse battery", DeviceInfo{
		Name:     "Pixel 9",
		Platform: "android",
	})
	if err != nil {
		t.Fatal(err)
	}
	return sess
}

func TestTokenCacheBoundedAndSweep(t *testing.T) {
	base := time.Unix(1_800_000_000, 0)
	s := &Service{
		tokenCache:      make(map[[sha256.Size]byte]cachedToken),
		cacheTTL:        30 * time.Second,
		maxCachedTokens: 4,
		now:             func() time.Time { return base },
	}

	// Insert 3 entries that expire at base+30s.
	var oldKeys [3][sha256.Size]byte
	for i := range oldKeys {
		oldKeys[i] = shaArray(newToken())
		s.storeCachedToken(oldKeys[i], Principal{UserID: uuid.New(), DeviceID: uuid.New()}, base, base, 0)
	}
	// Insert 1 entry later that expires at base+40s.
	liveKey := shaArray(newToken())
	s.storeCachedToken(liveKey, Principal{UserID: uuid.New(), DeviceID: uuid.New()}, base.Add(10*time.Second), base.Add(10*time.Second), 0)

	// At base+35s the first 3 entries are expired; inserting a new key should
	// sweep them and keep the still-valid liveKey intact.
	t35 := base.Add(35 * time.Second)
	newKey := shaArray(newToken())
	s.storeCachedToken(newKey, Principal{UserID: uuid.New(), DeviceID: uuid.New()}, t35, t35, 0)

	if len(s.tokenCache) != 2 {
		t.Fatalf("cache len after expired sweep = %d, want 2", len(s.tokenCache))
	}
	if _, ok := s.tokenCache[liveKey]; !ok {
		t.Fatal("still-valid entry was evicted when expired entries could have been swept")
	}

	// Insert many live tokens at the same timestamp; size must never exceed maxCachedTokens.
	for range 20 {
		k := shaArray(newToken())
		s.storeCachedToken(k, Principal{UserID: uuid.New(), DeviceID: uuid.New()}, t35, t35, 0)
		if len(s.tokenCache) > s.maxCachedTokens {
			t.Fatalf("cache size %d exceeded max %d", len(s.tokenCache), s.maxCachedTokens)
		}
	}
}

func TestTokenCacheRevokeGenBlocksStaleStore(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	s := &Service{
		tokenCache:      make(map[[sha256.Size]byte]cachedToken),
		cacheTTL:        30 * time.Second,
		maxCachedTokens: 100,
		now:             func() time.Time { return now },
	}
	key := shaArray(newToken())
	_, gen, ok := s.lookupCachedToken(key, now)
	if ok {
		t.Fatal("expected cache miss")
	}
	// Simulate a revocation committing while the lookup was in flight.
	s.evictRevokedToken(key[:])
	s.storeCachedToken(key, Principal{UserID: uuid.New(), DeviceID: uuid.New()}, now, now, gen)

	if len(s.tokenCache) != 0 {
		t.Fatalf("stale store populated cache (len=%d)", len(s.tokenCache))
	}
}

func TestTokenCacheHitsAvoidDBAndExpire(t *testing.T) {
	svc, pool, tracer, clock := newTracedAccountService(t)
	ctx := context.Background()

	sess := registerTestUser(t, svc, "sam")
	loginSess, err := svc.Login(ctx, "sam", "correct horse battery", DeviceInfo{
		Name:     "iPhone",
		Platform: "ios",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Neither Register nor Login may warm the cache.
	svc.cacheMu.RLock()
	warmed := len(svc.tokenCache)
	svc.cacheMu.RUnlock()
	if warmed != 0 {
		t.Fatalf("Register/Login warmed cache with %d entries, want 0", warmed)
	}

	// First Authenticate misses cache and hits Postgres once.
	tracer.Reset()
	p1, err := svc.Authenticate(ctx, sess.Token)
	if err != nil {
		t.Fatal(err)
	}
	if p1.UserID != sess.User.ID || p1.DeviceID != sess.DeviceID {
		t.Fatalf("got principal %+v, want user=%s device=%s", p1, sess.User.ID, sess.DeviceID)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("first Authenticate ran %d queries, want 1", got)
	}

	// Second Authenticate within TTL must hit cache with zero DB queries.
	tracer.Reset()
	p2, err := svc.Authenticate(ctx, sess.Token)
	if err != nil {
		t.Fatal(err)
	}
	if p2 != p1 {
		t.Fatalf("cached principal %+v != %+v", p2, p1)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("cached Authenticate ran %d queries, want 0", got)
	}

	// Login token was also not pre-warmed.
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, loginSess.Token); err != nil {
		t.Fatal(err)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("first Authenticate on login token ran %d queries, want 1", got)
	}

	// Advance clock past TTL; Authenticate must query Postgres again.
	clock.Add(int64(tokenCacheTTL + time.Second))
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expired Authenticate ran %d queries, want 1", got)
	}

	// Verify lastSeenEvery fallthrough: backdate last_seen_at in DB, expire
	// cache so DB reads the old last_seen_at only if we set cache lastSeen
	// close to the threshold. Advance clock across lastSeenEvery while inside
	// tokenCacheTTL so the cache entry itself triggers DB fallthrough.
	svc.cacheMu.Lock()
	k := shaArray(sess.Token)
	e := svc.tokenCache[k]
	now := svc.now()
	e.lastSeen = now.Add(-(lastSeenEvery - 5*time.Second))
	e.expiresAt = now.Add(tokenCacheTTL)
	svc.tokenCache[k] = e
	svc.cacheMu.Unlock()
	if _, err := pool.Exec(ctx, `UPDATE devices SET last_seen_at = now() - interval '10 minutes' WHERE id = $1`, sess.DeviceID); err != nil {
		t.Fatal(err)
	}

	// Advance 10s: still within 30s TTL, but past 5m lastSeenEvery.
	clock.Add(int64(10 * time.Second))
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	// Expect SELECT + UPDATE last_seen_at.
	if got := tracer.Count(); got != 2 {
		t.Fatalf("lastSeenEvery fallthrough ran %d queries, want 2 (SELECT + UPDATE)", got)
	}

	// Immediately calling Authenticate again hits cache with refreshed lastSeen.
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("post-refresh Authenticate ran %d queries, want 0", got)
	}
}

func TestRevokeDeviceEvictsCachedToken(t *testing.T) {
	svc, _, tracer, _ := newTracedAccountService(t)
	ctx := context.Background()

	sess := registerTestUser(t, svc, "ria")

	// Warm the cache and verify it hits without DB queries.
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("expected cache hit (0 queries), got %d", got)
	}

	if err := svc.RevokeDevice(ctx, sess.User.ID, sess.DeviceID); err != nil {
		t.Fatal(err)
	}

	// Revoked token must fail immediately even within TTL.
	if _, err := svc.Authenticate(ctx, sess.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("Authenticate after RevokeDevice = %v, want ErrUnauthorized", err)
	}
}

func TestAuthenticateRevokeStaleFillRace(t *testing.T) {
	svc, _, tracer, _ := newTracedAccountService(t)
	ctx := context.Background()

	sess := registerTestUser(t, svc, "kai")

	// Pause Authenticate right after its SELECT finishes (having seen the row),
	// before storeCachedToken runs, while RevokeDevice commits on another conn.
	queryDone := make(chan struct{})
	resumeAuth := make(chan struct{})
	tracer.SetOnQueryEnd("SELECT id, user_id, last_seen_at FROM devices", func() {
		close(queryDone)
		<-resumeAuth
	})

	authErrCh := make(chan error, 1)
	go func() {
		_, err := svc.Authenticate(ctx, sess.Token)
		authErrCh <- err
	}()

	<-queryDone
	if err := svc.RevokeDevice(ctx, sess.User.ID, sess.DeviceID); err != nil {
		close(resumeAuth)
		t.Fatal(err)
	}
	close(resumeAuth)

	if err := <-authErrCh; err != nil {
		t.Fatalf("in-flight Authenticate returned unexpected error: %v", err)
	}

	// RevokeDevice bumped revokeGen, so the in-flight Authenticate must not
	// have inserted the revoked token into the cache.
	svc.cacheMu.RLock()
	_, stillCached := svc.tokenCache[shaArray(sess.Token)]
	svc.cacheMu.RUnlock()
	if stillCached {
		t.Fatal("revoked token entered cache after concurrent RevokeDevice")
	}

	if _, err := svc.Authenticate(ctx, sess.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("Authenticate after stale-fill race = %v, want ErrUnauthorized", err)
	}
}

func TestAuthenticateFreshBypassesCache(t *testing.T) {
	svc, pool, tracer, _ := newTracedAccountService(t)
	ctx := context.Background()

	sess := registerTestUser(t, svc, "maya")

	// Warm the cache.
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	tracer.Reset()
	if _, err := svc.Authenticate(ctx, sess.Token); err != nil {
		t.Fatal(err)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("expected cache hit (0 queries), got %d", got)
	}

	// AuthenticateFresh must still hit Postgres.
	tracer.Reset()
	p, err := svc.AuthenticateFresh(ctx, sess.Token)
	if err != nil {
		t.Fatal(err)
	}
	if p.UserID != sess.User.ID || p.DeviceID != sess.DeviceID {
		t.Fatalf("AuthenticateFresh principal = %+v", p)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("AuthenticateFresh ran %d queries, want 1", got)
	}

	// Direct SQL delete leaves the cache warm, but AuthenticateFresh rejects it.
	if _, err := pool.Exec(ctx, `DELETE FROM devices WHERE id = $1`, sess.DeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthenticateFresh(ctx, sess.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("AuthenticateFresh after SQL delete = %v, want ErrUnauthorized", err)
	}
}

func TestInvalidTokensNeverCached(t *testing.T) {
	svc, _, tracer, _ := newTracedAccountService(t)
	ctx := context.Background()

	unknown := strings.Repeat("A", tokenLen)
	for range 3 {
		tracer.Reset()
		if _, err := svc.Authenticate(ctx, "not-a-valid-token"); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("malformed token err = %v, want ErrUnauthorized", err)
		}
		if got := tracer.Count(); got != 0 {
			t.Fatalf("malformed token hit DB (%d queries)", got)
		}

		tracer.Reset()
		if _, err := svc.Authenticate(ctx, unknown); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("unknown token err = %v, want ErrUnauthorized", err)
		}
		if got := tracer.Count(); got != 1 {
			t.Fatalf("unknown token ran %d queries, want 1 (misses must not be cached)", got)
		}
	}

	svc.cacheMu.RLock()
	n := len(svc.tokenCache)
	svc.cacheMu.RUnlock()
	if n != 0 {
		t.Fatalf("cache has %d entries after invalid lookups, want 0", n)
	}
}
