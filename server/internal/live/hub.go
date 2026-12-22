// Package live implements the in-memory WebSocket nudge hub for GET /v1/live.
package live

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

const (
	defaultCoalesceWindow = time.Second
	// Clients (LIVE_HEARTBEAT_TIMEOUT_MS in @lite/core) drop a socket after
	// 50 s with no message. That covers one ping interval (30 s), a write that
	// takes the full write timeout (5 s), and 15 s of network and timer
	// headroom. Change both together, and don't ping more often: each ping
	// wakes the phone's radio.
	defaultPingInterval = 30 * time.Second
	defaultWriteTimeout = 5 * time.Second
	defaultPingTimeout  = 10 * time.Second
	notifyBufferSize    = 64
	// shutdownCloseWait bounds how long Shutdown waits for close handshakes.
	// A half-open client never answers, and websocket.Conn.Close waits 5 s
	// for it, which would hold up every deploy while a phone has a dead socket.
	shutdownCloseWait = time.Second
)

// Options tunes Hub timings for tests. Zero values use the protocol defaults.
type Options struct {
	CoalesceWindow time.Duration
	PingInterval   time.Duration
	WriteTimeout   time.Duration
	PingTimeout    time.Duration
}

type helloMsg struct {
	T string `json:"t"`
	V int    `json:"v"`
}

type changedMsg struct {
	T     string    `json:"t"`
	Owner uuid.UUID `json:"owner"`
}

type client struct {
	userID   uuid.UUID
	deviceID uuid.UUID
	notifyCh chan uuid.UUID
	revokeCh chan struct{}
}

// Hub tracks open WebSocket connections and an in-memory friend graph so push
// and social notifications require zero database queries.
type Hub struct {
	log            *slog.Logger
	coalesceWindow time.Duration
	pingInterval   time.Duration
	writeTimeout   time.Duration
	pingTimeout    time.Duration

	baseCtx context.Context
	cancel  context.CancelFunc

	mu      sync.RWMutex
	closed  bool
	friends map[uuid.UUID]map[uuid.UUID]struct{}
	pairRev map[[2]uuid.UUID]int64
	clients map[uuid.UUID]map[*client]struct{}

	wg sync.WaitGroup
}

// New creates a Hub. Call LoadFriends before serving traffic so push
// notifications reach friends immediately on startup.
func New(log *slog.Logger, opts Options) *Hub {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	cw := opts.CoalesceWindow
	if cw <= 0 {
		cw = defaultCoalesceWindow
	}
	pi := opts.PingInterval
	if pi <= 0 {
		pi = defaultPingInterval
	}
	wt := opts.WriteTimeout
	if wt <= 0 {
		wt = defaultWriteTimeout
	}
	pt := opts.PingTimeout
	if pt <= 0 {
		pt = defaultPingTimeout
	}
	baseCtx, cancel := context.WithCancel(context.Background())
	return &Hub{
		log:            log,
		coalesceWindow: cw,
		pingInterval:   pi,
		writeTimeout:   wt,
		pingTimeout:    pt,
		baseCtx:        baseCtx,
		cancel:         cancel,
		friends:        make(map[uuid.UUID]map[uuid.UUID]struct{}),
		pairRev:        make(map[[2]uuid.UUID]int64),
		clients:        make(map[uuid.UUID]map[*client]struct{}),
	}
}

// LoadFriends seeds the in-memory friend cache from PostgreSQL at startup.
func (h *Hub) LoadFriends(ctx context.Context, pool *pgxpool.Pool) error {
	rows, err := pool.Query(ctx, `SELECT user_id, friend_id FROM friendships`)
	if err != nil {
		return err
	}
	defer rows.Close()

	graph := make(map[uuid.UUID]map[uuid.UUID]struct{})
	for rows.Next() {
		var u, f uuid.UUID
		if err := rows.Scan(&u, &f); err != nil {
			return err
		}
		if graph[u] == nil {
			graph[u] = make(map[uuid.UUID]struct{})
		}
		graph[u][f] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return err
	}

	h.mu.Lock()
	h.friends = graph
	h.mu.Unlock()
	return nil
}

func pairKey(a, b uuid.UUID) [2]uuid.UUID {
	if bytes.Compare(a[:], b[:]) <= 0 {
		return [2]uuid.UUID{a, b}
	}
	return [2]uuid.UUID{b, a}
}

// SetFriend updates the in-memory friend cache for pair (a, b) if u1Rev is
// newer than any revision already applied for that pair (or u1Rev == 0 for
// unconditional test updates).
func (h *Hub) SetFriend(a, b uuid.UUID, isFriend bool, u1Rev int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	key := pairKey(a, b)
	if u1Rev > 0 && u1Rev <= h.pairRev[key] {
		return
	}
	if u1Rev > 0 {
		h.pairRev[key] = u1Rev
	}
	if isFriend {
		if h.friends[a] == nil {
			h.friends[a] = make(map[uuid.UUID]struct{})
		}
		h.friends[a][b] = struct{}{}
		if h.friends[b] == nil {
			h.friends[b] = make(map[uuid.UUID]struct{})
		}
		h.friends[b][a] = struct{}{}
		return
	}
	if fs := h.friends[a]; fs != nil {
		delete(fs, b)
		if len(fs) == 0 {
			delete(h.friends, a)
		}
	}
	if fs := h.friends[b]; fs != nil {
		delete(fs, a)
		if len(fs) == 0 {
			delete(h.friends, b)
		}
	}
}

// AddFriend unconditionally records a mutual friendship in the cache.
func (h *Hub) AddFriend(a, b uuid.UUID) { h.SetFriend(a, b, true, 0) }

// RemoveFriend unconditionally removes a mutual friendship from the cache.
func (h *Hub) RemoveFriend(a, b uuid.UUID) { h.SetFriend(a, b, false, 0) }

// CloseDevice closes any live WebSocket connections belonging to the revoked
// device with close code 4401 so it stops receiving nudges immediately.
func (h *Hub) CloseDevice(userID, deviceID uuid.UUID) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[userID] {
		if c.deviceID == deviceID {
			select {
			case c.revokeCh <- struct{}{}:
			default:
			}
		}
	}
}

// NotifyPush tells ownerID's devices, and ownerID's friends if toFriends is
// set, that ownerID's data changed. It skips sourceDeviceID, which can belong
// to a friend who reacted to or commented on ownerID's workout.
func (h *Hub) NotifyPush(ownerID, sourceDeviceID uuid.UUID, toFriends bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()

	for c := range h.clients[ownerID] {
		if c.deviceID == sourceDeviceID {
			continue
		}
		enqueue(c, ownerID)
	}
	if !toFriends {
		return
	}
	for friendID := range h.friends[ownerID] {
		for c := range h.clients[friendID] {
			if c.deviceID != sourceDeviceID {
				enqueue(c, ownerID)
			}
		}
	}
}

// NotifyFriendship wakes both users after an invite is accepted.
func (h *Hub) NotifyFriendship(a, b uuid.UUID) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[a] {
		enqueue(c, b)
	}
	for c := range h.clients[b] {
		enqueue(c, a)
	}
}

// NotifyUnfriend wakes both users after a friendship ends so each pulls the
// updated owners list.
func (h *Hub) NotifyUnfriend(a, b uuid.UUID) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients[a] {
		enqueue(c, b)
	}
	for c := range h.clients[b] {
		enqueue(c, a)
	}
}

func enqueue(c *client, ownerID uuid.UUID) {
	// Never block a push/social caller on a slow socket; dropping a nudge is safe.
	select {
	case c.notifyCh <- ownerID:
	default:
	}
}

// VerifyFunc re-checks device validity after the socket has been registered in
// the hub, closing the TOCTOU window between initial authentication and
// registration. Returning a non-zero status code closes the socket immediately
// before sending hello.
type VerifyFunc func(ctx context.Context) (status websocket.StatusCode, reason string)

// ServeConn registers an authenticated WebSocket connection, optionally
// re-verifies auth via verify, sends hello, and runs its coalesced write and
// ping loops until the client disconnects or the hub shuts down.
func (h *Hub) ServeConn(reqCtx context.Context, conn *websocket.Conn, userID, deviceID uuid.UUID, verify VerifyFunc) {
	c := &client{
		userID:   userID,
		deviceID: deviceID,
		notifyCh: make(chan uuid.UUID, notifyBufferSize),
		revokeCh: make(chan struct{}, 1),
	}

	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		_ = conn.Close(websocket.StatusGoingAway, "server shutting down")
		return
	}
	h.wg.Add(1)
	if h.clients[userID] == nil {
		h.clients[userID] = make(map[*client]struct{})
	}
	h.clients[userID][c] = struct{}{}
	h.mu.Unlock()

	defer func() {
		h.unregister(c)
		h.wg.Done()
	}()

	connCtx, cancel := context.WithCancel(reqCtx)
	defer cancel()

	// Re-check auth after registration: if revocation committed before this
	// check, verify catches it; if revocation commits after, CloseDevice sees
	// the registered client in h.clients.
	if verify != nil {
		if code, reason := verify(connCtx); code != 0 {
			_ = conn.Close(code, reason)
			return
		}
	}

	// CloseRead actively processes pong and close frames and rejects client data frames.
	readCtx := conn.CloseRead(connCtx)

	// Sent next to every ping frame. Ping frames never reach the app: neither
	// React Native's WebSocket nor the browser API exposes them, so a client
	// that judges liveness by what it hears would drop a healthy idle socket
	// every 50 s. Clients ignore unknown types, so old ones only see traffic.
	keepalivePayload := []byte(`{"t":"ping"}`)

	helloPayload, err := json.Marshal(helloMsg{T: "hello", V: version.ProtocolVersion})
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "internal error")
		return
	}
	if err := h.writeFrame(readCtx, conn, helloPayload); err != nil {
		_ = conn.CloseNow()
		return
	}

	pingTicker := time.NewTicker(h.pingInterval)
	defer pingTicker.Stop()

	lastSent := make(map[uuid.UUID]time.Time)
	pending := make(map[uuid.UUID]time.Time)
	var flushTimer *time.Timer
	var flushCh <-chan time.Time
	defer func() {
		if flushTimer != nil {
			flushTimer.Stop()
		}
	}()

	armFlush := func(now time.Time) {
		if len(pending) == 0 {
			if flushTimer != nil {
				flushTimer.Stop()
			}
			flushCh = nil
			return
		}
		var earliest time.Time
		for _, due := range pending {
			if earliest.IsZero() || due.Before(earliest) {
				earliest = due
			}
		}
		wait := max(0, earliest.Sub(now))
		if flushTimer == nil {
			flushTimer = time.NewTimer(wait)
		} else {
			flushTimer.Stop()
			flushTimer.Reset(wait)
		}
		flushCh = flushTimer.C
	}

	sendChanged := func(ownerID uuid.UUID) error {
		payload, err := json.Marshal(changedMsg{T: "changed", Owner: ownerID})
		if err != nil {
			return err
		}
		return h.writeFrame(readCtx, conn, payload)
	}

	for {
		select {
		case <-h.baseCtx.Done():
			_ = conn.Close(websocket.StatusGoingAway, "server shutting down")
			return

		case <-c.revokeCh:
			_ = conn.Close(websocket.StatusCode(4401), "unauthorized")
			return

		case <-readCtx.Done():
			_ = conn.CloseNow()
			return

		case ownerID := <-c.notifyCh:
			now := time.Now()
			if last, ok := lastSent[ownerID]; !ok || now.Sub(last) >= h.coalesceWindow {
				if err := sendChanged(ownerID); err != nil {
					_ = conn.CloseNow()
					return
				}
				lastSent[ownerID] = now
				delete(pending, ownerID)
				armFlush(now)
			} else if _, queued := pending[ownerID]; !queued {
				pending[ownerID] = last.Add(h.coalesceWindow)
				armFlush(now)
			}

		case <-flushCh:
			now := time.Now()
			for ownerID, due := range pending {
				if !now.Before(due) {
					if err := sendChanged(ownerID); err != nil {
						_ = conn.CloseNow()
						return
					}
					lastSent[ownerID] = now
					delete(pending, ownerID)
				}
			}
			// Prune stale entries from lastSent to bound memory across long-lived sockets.
			for ownerID, ts := range lastSent {
				if _, ok := pending[ownerID]; !ok && now.Sub(ts) >= h.coalesceWindow {
					delete(lastSent, ownerID)
				}
			}
			armFlush(now)

		case <-pingTicker.C:
			if err := h.writeFrame(readCtx, conn, keepalivePayload); err != nil {
				_ = conn.CloseNow()
				return
			}
			pctx, pcancel := context.WithTimeout(readCtx, h.pingTimeout)
			err := conn.Ping(pctx)
			pcancel()
			if err != nil {
				_ = conn.CloseNow()
				return
			}
		}
	}
}

func (h *Hub) writeFrame(ctx context.Context, conn *websocket.Conn, payload []byte) error {
	wctx, cancel := context.WithTimeout(ctx, h.writeTimeout)
	defer cancel()
	return conn.Write(wctx, websocket.MessageText, payload)
}

func (h *Hub) unregister(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if set := h.clients[c.userID]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.clients, c.userID)
		}
	}
}

// Shutdown closes all active WebSocket connections and waits until their
// goroutines exit, ctx expires, or shutdownCloseWait passes, whichever is
// first. Sockets whose peer never answers the close frame are left to die
// with the process.
func (h *Hub) Shutdown(ctx context.Context) {
	h.mu.Lock()
	h.closed = true
	h.mu.Unlock()

	h.cancel()

	done := make(chan struct{})
	go func() {
		h.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	case <-time.After(shutdownCloseWait):
		// Handlers still waiting on a silent peer die with the process.
	}
}
