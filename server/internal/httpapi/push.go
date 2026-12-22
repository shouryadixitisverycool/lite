package httpapi

import (
	"errors"
	"net/http"

	"github.com/shouryadixitisverycool/lite/server/internal/push"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// pushRoutes are outside the sync protocol's version: an app that gets 404
// here is talking to a server without push and hides the feature.
func (a *API) pushRoutes(mux *http.ServeMux) {
	mux.Handle("GET /v1/push", a.requireAuth(a.pushSettings))
	mux.Handle("PATCH /v1/push/categories", a.requireAuth(a.setPushCategories))
	mux.Handle("PUT /v1/push/token", a.requireAuth(a.setPushToken))
	mux.Handle("DELETE /v1/push/token", a.requireAuth(a.clearPushToken))
}

func (a *API) pushSettings(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	st, err := a.push.Settings(r.Context(), p.UserID)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (a *API) setPushCategories(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	var req map[syncsvc.ActivityKind]bool
	if !decode(w, r, &req) {
		return
	}
	if err := a.push.SetCategories(r.Context(), p.UserID, req); err != nil {
		a.failPush(w, r, err)
		return
	}
	a.pushSettings(w, r)
}

func (a *API) setPushToken(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	var req struct {
		Token string `json:"token"`
	}
	if !decode(w, r, &req) {
		return
	}
	if err := a.push.SetToken(r.Context(), p.DeviceID, req.Token); err != nil {
		a.failPush(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) clearPushToken(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	if err := a.push.ClearToken(r.Context(), p.DeviceID); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) failPush(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, push.ErrBadToken), errors.Is(err, push.ErrUnknownCategory):
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
	case errors.Is(err, push.ErrOff):
		writeError(w, http.StatusConflict, "push_off", "This server doesn't send notifications.")
	case errors.Is(err, push.ErrDeviceGone):
		unauthorized(w)
	default:
		a.fail(w, r, err)
	}
}
