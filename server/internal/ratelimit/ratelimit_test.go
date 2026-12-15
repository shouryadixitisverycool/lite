package ratelimit

import (
	"fmt"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

func TestBurstThenRefill(t *testing.T) {
	c := &clock{t: time.Unix(1_000_000, 0)}
	l := New(3, time.Minute, c.now)
	for i := range 3 {
		if ok, _ := l.Allow("k"); !ok {
			t.Fatalf("request %d refused inside burst", i)
		}
	}
	ok, wait := l.Allow("k")
	if ok || wait != time.Minute {
		t.Fatalf("4th: ok=%v wait=%v, want refused with 1m", ok, wait)
	}
	// Other keys are independent.
	if ok, _ := l.Allow("other"); !ok {
		t.Fatal("other key refused")
	}
	c.advance(30 * time.Second)
	if ok, wait := l.Allow("k"); ok || wait != 30*time.Second {
		t.Fatalf("after 30s: ok=%v wait=%v", ok, wait)
	}
	c.advance(30 * time.Second)
	if ok, _ := l.Allow("k"); !ok {
		t.Fatal("refused after a full interval")
	}
	if ok, _ := l.Allow("k"); ok {
		t.Fatal("refill gave more than one token")
	}
	// Refill stops at burst.
	c.advance(time.Hour)
	for range 3 {
		if ok, _ := l.Allow("k"); !ok {
			t.Fatal("refused after long idle")
		}
	}
	if ok, _ := l.Allow("k"); ok {
		t.Fatal("bucket refilled past burst")
	}
}

func TestSweepAndMaxKeys(t *testing.T) {
	c := &clock{t: time.Unix(1_000_000, 0)}
	l := New(1, time.Minute, c.now)
	l.maxKeys = 3
	for i := range 3 {
		l.Allow(fmt.Sprint(i))
	}
	// Table full, nothing idle: a new key is refused.
	if ok, _ := l.Allow("new"); ok {
		t.Fatal("new key allowed with a full table")
	}
	// Once the old buckets have refilled they are dropped and the new key fits.
	c.advance(2 * time.Minute)
	if ok, _ := l.Allow("new"); !ok {
		t.Fatal("new key refused after old buckets went idle")
	}
	if n := l.Len(); n != 1 {
		t.Fatalf("Len = %d after sweep, want 1", n)
	}
}
