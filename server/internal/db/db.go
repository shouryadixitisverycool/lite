// Package db opens the PostgreSQL pool and applies schema migrations.
package db

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Open creates a pool and waits until the database answers a ping, retrying
// with backoff until ctx is done. Retrying covers the usual race where the
// server container starts before PostgreSQL accepts connections.
func Open(ctx context.Context, url string, log *slog.Logger) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	cfg.AfterConnect = func(_ context.Context, conn *pgx.Conn) error {
		registerTypes(conn.TypeMap())
		return nil
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create pool: %w", err)
	}

	start := time.Now()
	delay := 250 * time.Millisecond
	var lastErr error
	for attempt := 1; ; attempt++ {
		pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := pool.Ping(pingCtx)
		cancel()
		if err == nil {
			return pool, nil
		}
		if ctx.Err() != nil {
			// This ping was cut off by ctx; keep the previous, real error.
			if lastErr == nil {
				lastErr = err
			}
			break
		}
		lastErr = err
		log.Warn("database not ready, retrying", "attempt", attempt, "retry_in", delay.String(), "err", err)
		select {
		case <-time.After(delay):
			delay = min(delay*2, 5*time.Second)
			continue
		case <-ctx.Done():
		}
		break
	}
	// lastErr is the last real ping error (e.g. connection refused, bad
	// password), not just "context deadline exceeded".
	pool.Close()
	// Wrap ctx.Err() too, so callers can tell a stop signal (Canceled) from
	// giving up (DeadlineExceeded).
	return nil, fmt.Errorf("database not reachable at %s:%d after %s: %w (%w)",
		cfg.ConnConfig.Host, cfg.ConnConfig.Port, time.Since(start).Round(time.Second), lastErr, ctx.Err())
}
