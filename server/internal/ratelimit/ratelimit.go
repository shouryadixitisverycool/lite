// Package ratelimit is an in-memory token bucket per key, for slowing down
// password guessing. State is lost on restart, which is fine for that job.
package ratelimit

import (
	"math"
	"sync"
	"time"
)

// Limiter allows burst requests per key at once, then one per every.
type Limiter struct {
	burst   float64
	every   time.Duration
	maxKeys int
	now     func() time.Time

	mu        sync.Mutex
	buckets   map[string]*bucket
	lastSweep time.Time
}

type bucket struct {
	tokens float64
	at     time.Time
}

// sweepEvery is how often Allow drops idle buckets to return memory.
const sweepEvery = time.Minute

// DefaultMaxKeys bounds memory: about 100 bytes per key, so 100,000 keys is
// around 10 MB.
const DefaultMaxKeys = 100_000

// New returns a Limiter. now is time.Now in production.
func New(burst int, every time.Duration, now func() time.Time) *Limiter {
	return &Limiter{
		burst:     float64(burst),
		every:     every,
		maxKeys:   DefaultMaxKeys,
		now:       now,
		buckets:   make(map[string]*bucket),
		lastSweep: now(),
	}
}

// Allow takes one token from key's bucket. If the bucket is empty it returns
// false and how long until a token is free.
//
// When the table is full and no idle bucket can be dropped, a tenth of the
// buckets are dropped at random to make room. Refusing new keys instead would
// let anyone with enough addresses lock everyone out. Eviction lets a flood
// reset some buckets, but each reset costs the attacker a large number of
// requests, and the other limiter (per IP or per username) still applies.
func (l *Limiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.lastSweep) > sweepEvery {
		l.sweep(now)
	}
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) >= l.maxKeys {
			// Sweeping is O(keys), so a flood of new keys sweeps at most
			// once a second.
			if now.Sub(l.lastSweep) > time.Second {
				l.sweep(now)
			}
			if len(l.buckets) >= l.maxKeys {
				l.evict(now, max(1, l.maxKeys/10))
			}
		}
		b = &bucket{tokens: l.burst, at: now}
		l.buckets[key] = b
	}
	b.tokens = l.refill(b, now)
	b.at = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration((1 - b.tokens) * float64(l.every))
	return false, wait
}

func (l *Limiter) refill(b *bucket, now time.Time) float64 {
	elapsed := now.Sub(b.at)
	if elapsed <= 0 {
		return b.tokens
	}
	return math.Min(l.burst, b.tokens+float64(elapsed)/float64(l.every))
}

// sweep drops buckets that have refilled completely. Forgetting them changes
// nothing, since a new bucket starts full.
func (l *Limiter) sweep(now time.Time) {
	l.lastSweep = now
	for k, b := range l.buckets {
		if l.refill(b, now) >= l.burst {
			delete(l.buckets, k)
		}
	}
}

// evict drops n buckets, those with at most one token used first, then any.
// One-shot junk keys look like the first kind; a bucket someone is actively
// guessing against doesn't, so it is the last to go. Go's map iteration
// order is random, so within each pass the choice is random.
func (l *Limiter) evict(now time.Time, n int) {
	for k, b := range l.buckets {
		if n <= 0 {
			return
		}
		if l.refill(b, now) >= l.burst-1 {
			delete(l.buckets, k)
			n--
		}
	}
	for k := range l.buckets {
		if n <= 0 {
			return
		}
		delete(l.buckets, k)
		n--
	}
}

// Len is the number of tracked keys.
func (l *Limiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}
