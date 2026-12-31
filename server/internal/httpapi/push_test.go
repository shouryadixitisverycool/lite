package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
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
	kinds := func() (out []string) {
		if err := e.pool.QueryRow(context.Background(), `SELECT kinds FROM push_tokens WHERE device_id = $1`, device).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if k := kinds(); k != nil {
		t.Errorf("an app that doesn't say what it knows: %v", k)
	}
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": "abc", "kinds": []string{"comment", "answer"}}), http.StatusNoContent, "")
	if k := kinds(); !slices.Equal(k, []string{"comment", "answer"}) {
		t.Errorf("kinds: %v", k)
	}
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": "abc", "kinds": []string{""}}), http.StatusBadRequest, "invalid_request")
	wantStatus(t, e.call("PUT", "/v1/push/token", tok, map[string]any{"token": ""}), http.StatusBadRequest, "invalid_request")

	r = e.call("PATCH", "/v1/push/categories", tok, map[string]any{"friendPr": false})
	wantStatus(t, r, http.StatusOK, "")
	if c, _ := r.body["categories"].(map[string]any); c["friendPr"] != false || c["friendStarted"] != true || c["comment"] != true || len(c) != 7 {
		t.Errorf("categories: %v", r.body)
	}
	wantStatus(t, e.call("PATCH", "/v1/push/categories", tok, map[string]any{"nope": false}), http.StatusBadRequest, "invalid_request")

	tokens := func() (n int) {
		if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM push_tokens WHERE device_id = $1`, device).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if tokens() != 1 {
		t.Error("the token was not saved")
	}
	wantStatus(t, e.call("POST", "/v1/logout", tok, nil), http.StatusNoContent, "")
	if tokens() != 0 {
		t.Error("signing out left the token")
	}
}
