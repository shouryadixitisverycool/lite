package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"testing"

	"github.com/shouryadixitisverycool/lite/server/internal/push"
)

type stubSender struct{}

func (stubSender) Send(context.Context, push.Message) error { return nil }
func (stubSender) ClientConfig() push.ClientConfig {
	return push.ClientConfig{ProjectID: "lite-demo", AppID: "1:1:android:a", APIKey: "key", SenderID: "1"}
}

func TestPushRoutes(t *testing.T) {
	e := newSyncEnv(t)
	log := slog.New(slog.DiscardHandler)
	serve := func(sender push.Sender) {
		e.h = New(log, e.pool, Options{Accounts: e.acc, Push: push.New(e.pool, log, push.Options{Sender: sender})}).Handler()
	}
	_, device, tok := e.registerUser("alice")

	// An older server has no such route, which is how the app tells.
	wantStatus(t, e.call("GET", "/v1/push", tok, nil), http.StatusNotFound, "")

	serve(nil)
	r := e.call("GET", "/v1/push", tok, nil)
	wantStatus(t, r, http.StatusOK, "")
	if r.body["enabled"] != false || r.body["firebase"] != nil {
		t.Errorf("push off: %v", r.body)
	}
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": "abc"}), http.StatusConflict, "push_off")

	serve(stubSender{})
	wantStatus(t, e.call("GET", "/v1/push", "", nil), http.StatusUnauthorized, "unauthorized")
	r = e.call("GET", "/v1/push", tok, nil)
	wantStatus(t, r, http.StatusOK, "")
	if fb, _ := r.body["firebase"].(map[string]any); r.body["enabled"] != true || fb["projectId"] != "lite-demo" || len(fb) != 4 {
		t.Errorf("push on: %v", r.body)
	}
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": "abc"}), http.StatusNoContent, "")
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": ""}), http.StatusBadRequest, "invalid_request")

	r = e.call("PATCH", "/v1/push/categories", tok, map[string]any{"friendPr": false})
	wantStatus(t, r, http.StatusOK, "")
	if c, _ := r.body["categories"].(map[string]any); c["friendPr"] != false || c["friendStarted"] != true || len(c) != 4 {
		t.Errorf("categories: %v", r.body)
	}
	wantStatus(t, e.call("PATCH", "/v1/push/categories", tok, map[string]any{"nope": false}), http.StatusBadRequest, "invalid_request")

	tokens := func() (n int) {
		if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM push_tokens WHERE device_id = $1`, device).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	wantStatus(t, e.call("DELETE", "/v1/push/token", tok, nil), http.StatusNoContent, "")
	if tokens() != 0 {
		t.Error("DELETE left the token")
	}
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": "abc"}), http.StatusNoContent, "")
	wantStatus(t, e.call("POST", "/v1/logout", tok, nil), http.StatusNoContent, "")
	if tokens() != 0 {
		t.Error("signing out left the token")
	}
}
