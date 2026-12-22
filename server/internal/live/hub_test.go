package live

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

type wsReader struct {
	conn   *websocket.Conn
	msgs   chan map[string]any
	closed chan error
	cancel context.CancelFunc
	srv    *httptest.Server
}

func dialTestHub(t *testing.T, h *Hub, userID, deviceID uuid.UUID) *wsReader {
	return dialTestHubVerify(t, h, userID, deviceID, nil)
}

func dialTestHubVerify(t *testing.T, h *Hub, userID, deviceID uuid.UUID, verify VerifyFunc) *wsReader {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		h.ServeConn(r.Context(), conn, userID, deviceID, verify)
	}))
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer dialCancel()
	conn, _, err := websocket.Dial(dialCtx, wsURL, nil)
	if err != nil {
		srv.Close()
		t.Fatalf("dial websocket: %v", err)
	}

	readCtx, cancel := context.WithCancel(context.Background())
	r := &wsReader{
		conn:   conn,
		msgs:   make(chan map[string]any, 16),
		closed: make(chan error, 1),
		cancel: cancel,
		srv:    srv,
	}
	go func() {
		for {
			typ, data, err := conn.Read(readCtx)
			if err != nil {
				r.closed <- err
				return
			}
			if typ != websocket.MessageText {
				r.closed <- err
				return
			}
			if len(data) > 1024 {
				t.Errorf("message length %d exceeds 1 KiB", len(data))
			}
			var m map[string]any
			if err := json.Unmarshal(data, &m); err != nil {
				r.closed <- err
				return
			}
			r.msgs <- m
		}
	}()
	t.Cleanup(func() {
		cancel()
		_ = conn.CloseNow()
		srv.Close()
	})
	return r
}

func (r *wsReader) next(t *testing.T, timeout time.Duration) map[string]any {
	t.Helper()
	select {
	case m := <-r.msgs:
		return m
	case err := <-r.closed:
		t.Fatalf("socket closed unexpectedly: %v", err)
		return nil
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for ws message")
		return nil
	}
}

func (r *wsReader) expectNone(t *testing.T, wait time.Duration) {
	t.Helper()
	select {
	case m := <-r.msgs:
		t.Fatalf("unexpected ws message: %v", m)
	case err := <-r.closed:
		t.Fatalf("socket closed unexpectedly: %v", err)
	case <-time.After(wait):
	}
}

func TestHubCoalescingAndRouting(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{
		CoalesceWindow: 120 * time.Millisecond,
		PingInterval:   time.Hour,
	})
	defer hub.Shutdown(context.Background())

	sam := uuid.New()
	samDev1 := uuid.New()
	samDev2 := uuid.New()
	ria := uuid.New()
	riaDev := uuid.New()
	hub.SetFriend(sam, ria, true, 10)

	samC1 := dialTestHub(t, hub, sam, samDev1)
	samC2 := dialTestHub(t, hub, sam, samDev2)
	riaC := dialTestHub(t, hub, ria, riaDev)

	for _, c := range []*wsReader{samC1, samC2, riaC} {
		msg := c.next(t, 2*time.Second)
		if msg["t"] != "hello" || msg["v"] != float64(version.ProtocolVersion) {
			t.Fatalf("unexpected hello: %v", msg)
		}
	}

	// Burst 5 pushes from samDev1 inside the coalesce window.
	for range 5 {
		hub.NotifyPush(sam, samDev1, true)
	}

	// Ria and samDev2 receive one immediate changed nudge, then one trailing nudge.
	for name, c := range map[string]*wsReader{"samDev2": samC2, "ria": riaC} {
		first := c.next(t, 2*time.Second)
		if first["t"] != "changed" || first["owner"] != sam.String() {
			t.Fatalf("%s first = %v", name, first)
		}
		second := c.next(t, 2*time.Second)
		if second["t"] != "changed" || second["owner"] != sam.String() {
			t.Fatalf("%s second = %v", name, second)
		}
		c.expectNone(t, 200*time.Millisecond)
	}

	// Pushing device must not receive its own nudge.
	samC1.expectNone(t, 200*time.Millisecond)

	// Stale lower-rev SetFriend(false, 9) must be ignored; newer rev 11 removes friendship.
	hub.SetFriend(sam, ria, false, 9)
	hub.NotifyPush(sam, samDev1, true)
	if m := riaC.next(t, 2*time.Second); m["t"] != "changed" || m["owner"] != sam.String() {
		t.Fatalf("stale remove dropped friend prematurely: %v", m)
	}
	_ = samC2.next(t, 2*time.Second)

	// Now remove at rev 11; Ria stays connected (reader is still alive!) and receives no nudge.
	hub.SetFriend(sam, ria, false, 11)
	time.Sleep(150 * time.Millisecond)
	hub.NotifyPush(sam, samDev1, true)
	if m := samC2.next(t, 2*time.Second); m["t"] != "changed" {
		t.Fatalf("samC2 missing nudge: %v", m)
	}
	riaC.expectNone(t, 200*time.Millisecond)

	// CloseDevice closes only the targeted device with 4401.
	hub.CloseDevice(sam, samDev2)
	select {
	case err := <-samC2.closed:
		if got := websocket.CloseStatus(err); got != 4401 {
			t.Fatalf("CloseDevice status = %d (err=%v), want 4401", got, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("CloseDevice did not close socket")
	}
}

func TestHubCleanShutdown(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{PingInterval: time.Hour})
	user := uuid.New()
	c := dialTestHub(t, hub, user, uuid.New())

	if msg := c.next(t, 2*time.Second); msg["t"] != "hello" {
		t.Fatalf("hello = %v", msg)
	}

	start := time.Now()
	shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	hub.Shutdown(shutCtx)

	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("Shutdown took %s, want fast clean handshake", elapsed)
	}
	select {
	case err := <-c.closed:
		if status := websocket.CloseStatus(err); status != websocket.StatusGoingAway {
			t.Fatalf("close status = %v (err=%v), want StatusGoingAway (1001)", status, err)
		}
	case <-time.After(time.Second):
		t.Fatal("client did not observe close after Shutdown")
	}
}

func TestHubPostRegistrationVerifyRejectsRevokedDevice(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{PingInterval: time.Hour})
	defer hub.Shutdown(context.Background())

	user := uuid.New()
	dev := uuid.New()
	c := dialTestHubVerify(t, hub, user, dev, func(context.Context) (websocket.StatusCode, string) {
		return websocket.StatusCode(4401), "unauthorized"
	})

	select {
	case m := <-c.msgs:
		t.Fatalf("revoked device received message before verify failed: %v", m)
	case err := <-c.closed:
		if status := websocket.CloseStatus(err); status != 4401 {
			t.Fatalf("close status = %v (err=%v), want 4401", status, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("revoked device was not closed")
	}
}

// The first changed for an owner goes out as soon as the push commits; only
// follow-ups inside the window wait, and the last one is still sent.
func TestHubLeadingEdgeTiming(t *testing.T) {
	const window = 400 * time.Millisecond
	hub := New(slog.New(slog.DiscardHandler), Options{CoalesceWindow: window, PingInterval: time.Hour})
	defer hub.Shutdown(context.Background())

	ria, sam := uuid.New(), uuid.New()
	hub.SetFriend(ria, sam, true, 0)
	samC := dialTestHub(t, hub, sam, uuid.New())
	_ = samC.next(t, 2*time.Second)

	start := time.Now()
	hub.NotifyPush(ria, uuid.New(), true)
	_ = samC.next(t, 2*time.Second)
	if lead := time.Since(start); lead > window/4 {
		t.Fatalf("first changed took %s, want well under the %s window", lead, window)
	}

	hub.NotifyPush(ria, uuid.New(), true)
	hub.NotifyPush(ria, uuid.New(), true)
	_ = samC.next(t, 2*window)
	if trail := time.Since(start); trail < window {
		t.Fatalf("follow-up arrived %s after the first push, before the %s coalesce window ended", trail, window)
	}
	samC.expectNone(t, window+100*time.Millisecond)
}

// Measures NotifyPush (called right after the push transaction commits) to
// the changed frame arriving at a friend's socket, for the PR's numbers.
func TestHubNotifyToFrameLatency(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{PingInterval: time.Hour})
	defer hub.Shutdown(context.Background())

	sam := uuid.New()
	samC := dialTestHub(t, hub, sam, uuid.New())
	_ = samC.next(t, 2*time.Second)

	const n = 300
	lat := make([]time.Duration, 0, n)
	for range n {
		// A new owner each time keeps every sample on the leading edge.
		owner := uuid.New()
		hub.SetFriend(owner, sam, true, 0)
		start := time.Now()
		hub.NotifyPush(owner, uuid.New(), true)
		_ = samC.next(t, 2*time.Second)
		lat = append(lat, time.Since(start))
	}
	slices.Sort(lat)
	p50, p95 := lat[n/2], lat[n*95/100]
	t.Logf("NotifyPush -> changed frame read: p50=%s p95=%s max=%s", p50, p95, lat[n-1])
	if p95 > 50*time.Millisecond {
		t.Fatalf("p95 %s, want under 50ms on loopback", p95)
	}
}

// Ping frames are invisible to React Native and browser WebSockets, so each
// ping also sends a text keepalive the client's silence timer can see.
func TestHubSendsTextKeepaliveWithEachPing(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{PingInterval: 50 * time.Millisecond})
	defer hub.Shutdown(context.Background())
	c := dialTestHub(t, hub, uuid.New(), uuid.New())

	if msg := c.next(t, 2*time.Second); msg["t"] != "hello" {
		t.Fatalf("hello = %v", msg)
	}
	for i := 0; i < 3; i++ {
		if msg := c.next(t, time.Second); msg["t"] != "ping" || len(msg) != 1 {
			t.Fatalf("keepalive %d = %v, want {\"t\":\"ping\"}", i, msg)
		}
	}
}

// A half-open client never answers the close frame. Shutdown must not wait
// the library's full 5 s close handshake for it.
func TestHubShutdownDoesNotWaitForHalfOpenClient(t *testing.T) {
	hub := New(slog.New(slog.DiscardHandler), Options{PingInterval: time.Hour})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		hub.ServeConn(r.Context(), conn, uuid.New(), uuid.New(), nil)
	}))
	defer srv.Close()
	dialCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Never read: the client can't see the close frame, like a dead phone.
	conn, _, err := websocket.Dial(dialCtx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	time.Sleep(100 * time.Millisecond)

	start := time.Now()
	shutCtx, cancelShut := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelShut()
	hub.Shutdown(shutCtx)
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Shutdown took %s with a half-open client, want about %s", elapsed, shutdownCloseWait)
	}
}
