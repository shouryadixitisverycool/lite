package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// syncRequestDeadline is the server-side context deadline for sync and social
// handlers per docs/sync-protocol.md.
const syncRequestDeadline = 10 * time.Second

func (a *API) syncRoutes(mux *http.ServeMux) {
	mux.Handle("POST /v1/sync/push", a.withSyncDeadline(a.requireAuth(a.syncPush)))
	mux.Handle("GET /v1/sync/pull", a.withSyncDeadline(a.requireAuth(a.syncPull)))
	mux.Handle("POST /v1/invites", a.withSyncDeadline(a.requireAuth(a.createFriendInvite)))
	mux.Handle("GET /v1/invites/{token}", a.withSyncDeadline(a.requireAuth(a.getFriendInvite)))
	mux.Handle("POST /v1/invites/{token}/accept", a.withSyncDeadline(a.requireAuth(a.acceptFriendInvite)))
	mux.Handle("DELETE /v1/friends/{userId}", a.withSyncDeadline(a.requireAuth(a.unfriend)))
	mux.HandleFunc("GET /i/{token}", a.inviteRedirect)
}

type parentCtxKey struct{}

// withSyncDeadline applies the 10-second request deadline outside requireAuth
// and bounds body reads via ResponseController.SetReadDeadline so slow bodies
// and auth queries share the same budget.
func (a *API) withSyncDeadline(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parentCtx := r.Context()
		ctx, cancel := context.WithTimeout(parentCtx, syncRequestDeadline)
		defer cancel()
		ctx = context.WithValue(ctx, parentCtxKey{}, parentCtx)
		if rc := http.NewResponseController(w); rc != nil {
			_ = rc.SetReadDeadline(time.Now().Add(syncRequestDeadline))
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func clientDisconnected(r *http.Request) bool {
	if parent, ok := r.Context().Value(parentCtxKey{}).(context.Context); ok {
		return parent.Err() != nil
	}
	return r.Context().Err() != nil
}

func (a *API) syncPush(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)

	r.Body = http.MaxBytesReader(w, r.Body, syncsvc.MaxPushBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Push body exceeds 1 MiB.")
			return
		}
		if errors.Is(err, os.ErrDeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) || (!clientDisconnected(r) && ctx.Err() != nil) {
			writeError(w, http.StatusServiceUnavailable, "unavailable", "Request timed out. Try again shortly.")
			return
		}
		if clientDisconnected(r) {
			return
		}
		writeError(w, http.StatusBadRequest, "bad_request", "Could not read request body.")
		return
	}

	rawOps, status, code, msg := decodePushBody(body)
	if status != 0 {
		writeError(w, status, code, msg)
		return
	}

	resp, err := a.sync.Push(ctx, p.UserID, p.DeviceID, rawOps)
	if err != nil {
		if clientDisconnected(r) {
			return
		}
		a.log.Error("sync push failed", "request_id", RequestID(ctx), "user_id", p.UserID, "device_id", p.DeviceID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func decodePushBody(body []byte) (ops []syncsvc.RawOp, errStatus int, errCode, errMsg string) {
	dec := json.NewDecoder(bytes.NewReader(body))
	var top map[string]json.RawMessage
	if err := dec.Decode(&top); err != nil || top == nil {
		return nil, http.StatusBadRequest, "bad_request", "Request body must be a JSON object."
	}
	// Reject trailing garbage after the JSON object.
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return nil, http.StatusBadRequest, "bad_request", "Request body must contain one JSON object."
	}

	rawOpsField, ok := top["ops"]
	if !ok {
		return nil, http.StatusBadRequest, "bad_request", "ops array is required."
	}
	trimmed := bytes.TrimSpace(rawOpsField)
	if len(trimmed) < 2 || trimmed[0] != '[' {
		return nil, http.StatusBadRequest, "bad_request", "ops must be a JSON array."
	}
	var rawElems []json.RawMessage
	if err := json.Unmarshal(trimmed, &rawElems); err != nil {
		return nil, http.StatusBadRequest, "bad_request", "ops must be a JSON array."
	}
	if len(rawElems) > syncsvc.MaxOpsPerPush {
		return nil, http.StatusRequestEntityTooLarge, "too_large", "At most 200 operations per push."
	}

	ops = make([]syncsvc.RawOp, len(rawElems))
	for i, elem := range rawElems {
		et := bytes.TrimSpace(elem)
		if len(et) < 2 || et[0] != '{' {
			return nil, http.StatusBadRequest, "bad_request", "Each operation must be a JSON object with a UUID opId."
		}
		var m map[string]json.RawMessage
		if err := json.Unmarshal(et, &m); err != nil || m == nil {
			return nil, http.StatusBadRequest, "bad_request", "Each operation must be a JSON object with a UUID opId."
		}
		rawOpID, ok := m["opId"]
		if !ok {
			return nil, http.StatusBadRequest, "bad_request", "Each operation must include a UUID opId."
		}
		var opIDStr string
		if err := json.Unmarshal(rawOpID, &opIDStr); err != nil {
			return nil, http.StatusBadRequest, "bad_request", "opId must be a UUID string."
		}
		opID, ok := syncsvc.ParseUUIDString(opIDStr)
		if !ok {
			return nil, http.StatusBadRequest, "bad_request", "opId must be a valid UUID."
		}
		flds, hasFlds := m["fields"]
		ops[i] = syncsvc.RawOp{
			OpID:   opID,
			Entity: m["entity"],
			ID:     m["id"],
			Kind:   m["kind"],
			Fields: flds,
			HasFld: hasFlds,
		}
	}
	return ops, 0, "", ""
}

func (a *API) syncPull(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)
	q := r.URL.Query()
	cursor := q.Get("cursor")
	limit := syncsvc.DefaultPullLimit
	if rawLimit := q.Get("limit"); rawLimit != "" {
		n, err := strconv.Atoi(rawLimit)
		if err != nil || n <= 0 {
			writeError(w, http.StatusBadRequest, "bad_request", "limit must be a positive integer.")
			return
		}
		limit = min(n, syncsvc.MaxPullLimit)
	}

	// withProtocol has already rejected a header that isn't a supported version.
	protocol, _ := strconv.Atoi(strings.TrimSpace(r.Header.Get(ProtocolHeader)))
	resp, err := a.sync.Pull(ctx, p.UserID, protocol, cursor, limit)
	if err != nil {
		if clientDisconnected(r) {
			return
		}
		a.log.Error("sync pull failed", "request_id", RequestID(ctx), "user_id", p.UserID, "device_id", p.DeviceID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *API) createFriendInvite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)
	inv, err := a.sync.CreateInvite(ctx, p.UserID, a.requestOrigin(r))
	if err != nil {
		if clientDisconnected(r) {
			return
		}
		a.log.Error("create friend invite failed", "request_id", RequestID(ctx), "user_id", p.UserID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	writeJSON(w, http.StatusCreated, inv)
}

func (a *API) getFriendInvite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)
	resp, err := a.sync.GetInvite(ctx, p.UserID, r.PathValue("token"))
	switch {
	case errors.Is(err, syncsvc.ErrInviteNotFound):
		writeError(w, http.StatusNotFound, "invite_not_found", "Invite not found.")
		return
	case errors.Is(err, syncsvc.ErrInviteExpired):
		writeError(w, http.StatusGone, "invite_expired", "Invite is expired or already used.")
		return
	case err != nil:
		if clientDisconnected(r) {
			return
		}
		a.log.Error("get friend invite failed", "request_id", RequestID(ctx), "user_id", p.UserID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *API) acceptFriendInvite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)
	token := r.PathValue("token")
	resp, err := a.sync.AcceptInvite(ctx, p.UserID, token)
	switch {
	case errors.Is(err, syncsvc.ErrInviteNotFound):
		writeError(w, http.StatusNotFound, "invite_not_found", "Invite not found.")
		return
	case errors.Is(err, syncsvc.ErrInviteExpired):
		writeError(w, http.StatusGone, "invite_expired", "Invite is expired or already used.")
		return
	case errors.Is(err, syncsvc.ErrAlreadyFriends):
		writeError(w, http.StatusConflict, "already_friends", "You are already friends.")
		return
	case errors.Is(err, syncsvc.ErrFriendLimitReached):
		writeError(w, http.StatusConflict, "friend_limit_reached", "Maximum number of friends reached.")
		return
	case errors.Is(err, syncsvc.ErrSelfInvite):
		writeError(w, http.StatusBadRequest, "self_invite", "You cannot accept your own invite.")
		return
	case err != nil:
		if clientDisconnected(r) {
			return
		}
		a.log.Error("accept friend invite failed", "request_id", RequestID(ctx), "user_id", p.UserID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *API) unfriend(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := PrincipalFrom(ctx)
	targetID, ok := syncsvc.ParseUUIDString(r.PathValue("userId"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_friends", "Not friends with that user.")
		return
	}
	err := a.sync.Unfriend(ctx, p.UserID, targetID)
	switch {
	case errors.Is(err, syncsvc.ErrNotFriends):
		writeError(w, http.StatusNotFound, "not_friends", "Not friends with that user.")
		return
	case err != nil:
		if clientDisconnected(r) {
			return
		}
		a.log.Error("unfriend failed", "request_id", RequestID(ctx), "user_id", p.UserID, "friend_id", targetID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) inviteRedirect(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	if !syncsvc.WellFormedInviteToken(token) {
		writeError(w, http.StatusNotFound, "invite_not_found", "Invite not found.")
		return
	}
	origin := a.requestOrigin(r)
	target := "lite://invite?server=" + url.QueryEscape(origin) + "&token=" + token
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, target, http.StatusFound)
}

func (a *API) requestOrigin(r *http.Request) string {
	if a.publicURL != "" {
		return a.publicURL
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	} else {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			host = r.RemoteAddr
		}
		if a.trustForwardedProto(host) {
			if strings.EqualFold(lastHeaderValue(r.Header.Values("X-Forwarded-Proto")), "https") {
				scheme = "https"
			}
		}
	}
	if r.Host == "" {
		return scheme + "://localhost"
	}
	return scheme + "://" + r.Host
}

// lastHeaderValue returns the last non-empty comma-separated entry across all
// occurrences of a header, which is the value appended by the closest proxy.
// Earlier entries come from the client and can be forged.
func lastHeaderValue(values []string) string {
	for i := len(values) - 1; i >= 0; i-- {
		parts := strings.Split(values[i], ",")
		for j := len(parts) - 1; j >= 0; j-- {
			if v := strings.TrimSpace(parts[j]); v != "" {
				return v
			}
		}
	}
	return ""
}

// trustForwardedProto reports whether X-Forwarded-Proto from peer host may be
// believed for invite URLs. When TrustedProxies is configured, only those
// peers are trusted. When TrustedProxies is empty, loopback and private
// network peers are trusted while public-internet peers are not.
func (a *API) trustForwardedProto(host string) bool {
	if len(a.trustedProxies) > 0 {
		return a.fromProxy(host)
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	ip = ip.Unmap()
	return ip.IsLoopback() || ip.IsPrivate()
}

// liveSocket upgrades GET /v1/live to a WebSocket first, then validates the
// protocol header and bearer token, closing immediately with custom status
// codes (4426, 4400, 4401) so React Native can distinguish failures.
func (a *API) liveSocket(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Auth is strictly bearer-token based (no cookies), and native mobile
		// clients do not send browser Origin headers.
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}

	switch checkProtocol(r.Header.Get(ProtocolHeader), a.minProto, a.maxProto) {
	case protoTooOld:
		_ = conn.Close(websocket.StatusCode(4426), "protocol_too_old")
		return
	case protoTooNew:
		_ = conn.Close(websocket.StatusCode(4400), "protocol_too_new")
		return
	}

	token, ok := bearerToken(r)
	if !ok {
		_ = conn.Close(websocket.StatusCode(4401), "unauthorized")
		return
	}

	authCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	p, err := a.accounts.Authenticate(authCtx, token)
	cancel()
	switch {
	case errors.Is(err, accounts.ErrUnauthorized):
		_ = conn.Close(websocket.StatusCode(4401), "unauthorized")
		return
	case err != nil:
		a.log.Error("live authenticate", "request_id", RequestID(r.Context()), "err", err)
		_ = conn.Close(websocket.StatusTryAgainLater, "unavailable")
		return
	}

	verify := func(ctx context.Context) (websocket.StatusCode, string) {
		vctx, vcancel := context.WithTimeout(ctx, 5*time.Second)
		_, verr := a.accounts.AuthenticateFresh(vctx, token)
		vcancel()
		switch {
		case errors.Is(verr, accounts.ErrUnauthorized):
			return websocket.StatusCode(4401), "unauthorized"
		case verr != nil:
			a.log.Error("live re-authenticate", "request_id", RequestID(r.Context()), "err", verr)
			return websocket.StatusTryAgainLater, "unavailable"
		default:
			return 0, ""
		}
	}

	a.live.ServeConn(r.Context(), conn, p.UserID, p.DeviceID, verify)
}
