package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/ratelimit"
)

// Rate limits for the unauthenticated endpoints. Each is a token bucket: the
// first number is how many requests go through at once, then one more per
// interval. Every attempt counts, successful or not.
//
// Per username, 10 then one per 2 minutes caps an online guesser at about 720
// tries a day per account. Per IP stops one client spraying many usernames.
// Register only limits per IP: invite codes carry 100 bits of entropy, and a
// per-username register bucket lets a stranger without a code block a friend's
// chosen username. Someone who knows your username can keep you from signing in
// on a new phone while they keep guessing; your signed-in devices keep working,
// because tokens don't go through this.
type limits struct {
	loginIP, loginUser, registerIP *ratelimit.Limiter
}

func newLimits(now func() time.Time) limits {
	return limits{
		loginIP:    ratelimit.New(10, time.Minute, now),
		loginUser:  ratelimit.New(10, 2*time.Minute, now),
		registerIP: ratelimit.New(5, 10*time.Minute, now),
	}
}

// maxBodyBytes caps JSON bodies on account endpoints.
const maxBodyBytes = 16 << 10

type principalKey struct{}

// PrincipalFrom returns the user and device that requireAuth put in ctx.
func PrincipalFrom(ctx context.Context) (accounts.Principal, bool) {
	p, ok := ctx.Value(principalKey{}).(accounts.Principal)
	return p, ok
}

func (a *API) accountRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/register", a.register)
	mux.HandleFunc("POST /v1/login", a.login)
	mux.Handle("POST /v1/logout", a.requireAuth(a.logout))
	mux.Handle("GET /v1/me", a.requireAuth(a.me))
	mux.Handle("GET /v1/devices", a.requireAuth(a.devices))
	mux.Handle("DELETE /v1/devices/{id}", a.requireAuth(a.revokeDevice))
	mux.Handle("POST /v1/server-invites", a.requireAuth(a.createInvite))
	mux.HandleFunc("GET "+joinPrefix, a.joinPage)
}

// requireAuth checks the bearer token and puts the Principal in the request
// context. A missing, unknown or revoked token gets 401 unauthorized, which
// tells the app to sign in again. A database error gets 503 instead, so the
// app retries and doesn't throw away a good token.
func (a *API) requireAuth(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := bearerToken(r)
		if !ok {
			unauthorized(w)
			return
		}
		p, err := a.accounts.Authenticate(r.Context(), token)
		switch {
		case errors.Is(err, accounts.ErrUnauthorized):
			unauthorized(w)
			return
		case err != nil:
			a.log.Error("authenticate", "request_id", RequestID(r.Context()), "err", err)
			writeError(w, http.StatusServiceUnavailable, "unavailable", "Try again shortly.")
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), principalKey{}, p)))
	})
}

func bearerToken(r *http.Request) (string, bool) {
	h := r.Header.Get("Authorization")
	const prefix = "bearer "
	if len(h) <= len(prefix) || !strings.EqualFold(h[:len(prefix)], prefix) {
		return "", false
	}
	return strings.TrimSpace(h[len(prefix):]), true
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="lite"`)
	writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in again.")
}

type registerRequest struct {
	InviteCode string              `json:"inviteCode"`
	Username   string              `json:"username"`
	Password   string              `json:"password"`
	Device     accounts.DeviceInfo `json:"device"`
}

func (a *API) register(w http.ResponseWriter, r *http.Request) {
	if !a.allow(w, a.limits.registerIP, a.ipKey(r)) {
		return
	}
	var req registerRequest
	if !decode(w, r, &req) {
		return
	}
	sess, friend, err := a.accounts.Register(r.Context(), req.InviteCode, req.Username, req.Password, req.Device)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	a.log.Info("account created", "request_id", RequestID(r.Context()), "user_id", sess.User.ID, "device_id", sess.DeviceID)
	if friend != nil && a.sync != nil {
		a.sync.RecordJoined(sess.User.ID, friend.FriendID)
	}
	if friend != nil && a.live != nil {
		// Same post-commit calls as a friend invite accept. The new user has
		// no socket yet, so in practice this nudges the inviter.
		a.live.SetFriend(sess.User.ID, friend.FriendID, true, friend.PairRev)
		a.live.NotifyFriendship(sess.User.ID, friend.FriendID)
	}
	writeJSON(w, http.StatusCreated, sess)
}

type loginRequest struct {
	Username string              `json:"username"`
	Password string              `json:"password"`
	Device   accounts.DeviceInfo `json:"device"`
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	if !a.allow(w, a.limits.loginIP, a.ipKey(r)) {
		return
	}
	var req loginRequest
	if !decode(w, r, &req) {
		return
	}
	// Only a request that will cost an argon2 hash gets a per-username limiter key.
	if err := accounts.CheckLogin(req.Username, req.Password, req.Device); err != nil {
		a.fail(w, r, err)
		return
	}
	if !a.allow(w, a.limits.loginUser, accounts.NormalizeUsername(req.Username)) {
		return
	}
	sess, err := a.accounts.Login(r.Context(), req.Username, req.Password, req.Device)
	if err != nil {
		if errors.Is(err, accounts.ErrInvalidCredentials) {
			// No username: people type passwords into the wrong field.
			a.log.Info("login failed", "request_id", RequestID(r.Context()), "ip", a.clientIP(r))
		}
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (a *API) logout(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	if err := a.accounts.RevokeDevice(r.Context(), p.UserID, p.DeviceID); err != nil && !errors.Is(err, accounts.ErrNotFound) {
		a.fail(w, r, err)
		return
	}
	if a.live != nil {
		a.live.CloseDevice(p.UserID, p.DeviceID)
	}
	w.WriteHeader(http.StatusNoContent)
}

type meResponse struct {
	accounts.User
	DeviceID uuid.UUID `json:"deviceId"`
}

func (a *API) me(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	u, err := a.accounts.Me(r.Context(), p.UserID)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, meResponse{User: u, DeviceID: p.DeviceID})
}

type deviceJSON struct {
	accounts.Device
	Current bool `json:"current"`
}

func (a *API) devices(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	ds, err := a.accounts.Devices(r.Context(), p.UserID)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := make([]deviceJSON, len(ds))
	for i, d := range ds {
		out[i] = deviceJSON{Device: d, Current: d.ID == p.DeviceID}
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": out})
}

func (a *API) revokeDevice(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		a.fail(w, r, accounts.ErrNotFound)
		return
	}
	if err := a.accounts.RevokeDevice(r.Context(), p.UserID, id); err != nil {
		a.fail(w, r, err)
		return
	}
	if a.live != nil {
		a.live.CloseDevice(p.UserID, id)
	}
	w.WriteHeader(http.StatusNoContent)
}

type createInviteRequest struct {
	AddFriend *bool `json:"addFriend"`
}

func (a *API) createInvite(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	// Apps up to 1.6.0 send no body. Those codes make friends.
	var req createInviteRequest
	if !decodeOptional(w, r, &req) {
		return
	}
	addFriend := req.AddFriend == nil || *req.AddFriend
	code, exp, err := a.accounts.CreateInvite(r.Context(), &p, addFriend)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"code": code,
		// Apps share this link. A server without it (0.3.0 and older) has no
		// /join page, so they share the server and the code as text instead.
		"url":       accounts.JoinURL(a.requestOrigin(r), code),
		"expiresAt": exp.UTC(),
		// Says the choice was understood. Servers up to 0.5.3 ignore it, always
		// make friends and don't send this.
		"addFriend": addFriend,
	})
}

// allow applies one limiter and writes 429 if the key is over its limit.
func (a *API) allow(w http.ResponseWriter, l *ratelimit.Limiter, key string) bool {
	ok, wait := l.Allow(key)
	if ok {
		return true
	}
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
	writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.")
	return false
}

// decodeOptional is decode for a body that may be missing. It looks at the body
// and not at Content-Length, which an empty chunked request doesn't have.
func decodeOptional(w http.ResponseWriter, r *http.Request, v any) bool {
	body := bufio.NewReader(r.Body)
	if _, err := body.Peek(1); errors.Is(err, io.EOF) {
		return true
	}
	r.Body = io.NopCloser(body)
	return decode(w, r, v)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Request body is too large.")
		} else {
			writeError(w, http.StatusBadRequest, "invalid_request", "Request body must be a JSON object.")
		}
		return false
	}
	return true
}

// fail maps a Service error to a response. Unknown errors are logged and
// become a bare 500, so nothing internal reaches the client.
func (a *API) fail(w http.ResponseWriter, r *http.Request, err error) {
	var verr *accounts.ValidationError
	switch {
	case errors.As(err, &verr):
		writeError(w, http.StatusBadRequest, "invalid_request", verr.Error())
	case errors.Is(err, accounts.ErrUnauthorized):
		unauthorized(w)
	case errors.Is(err, accounts.ErrInvalidCredentials):
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Wrong username or password.")
	case errors.Is(err, accounts.ErrInvalidInvite):
		writeError(w, http.StatusForbidden, "invalid_invite", "This invite code is wrong, expired or already used.")
	case errors.Is(err, accounts.ErrUsernameTaken):
		writeError(w, http.StatusConflict, "username_taken", "That username is taken.")
	case errors.Is(err, accounts.ErrTooManyInvites):
		writeError(w, http.StatusConflict, "too_many_invites",
			"You can make "+strconv.Itoa(accounts.MaxInvites)+" invite codes a week. Try again later.")
	case errors.Is(err, accounts.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Not found.")
	case r.Context().Err() != nil:
		// The client went away; nobody is reading the response.
	default:
		a.log.Error("request failed", "request_id", RequestID(r.Context()), "path", logPath(r), "err", err)
		writeError(w, http.StatusInternalServerError, "internal", "Internal server error.")
	}
}

// clientIP is the TCP peer, or, when the peer is one of TrustedProxies, the
// last X-Forwarded-For entry, which is the one that proxy appended. Earlier
// entries come from the client and can say anything.
func (a *API) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if a.fromProxy(host) {
		xff := r.Header.Values("X-Forwarded-For")
		if len(xff) > 0 {
			last := xff[len(xff)-1]
			if i := strings.LastIndexByte(last, ','); i >= 0 {
				last = last[i+1:]
			}
			if ip := net.ParseIP(strings.TrimSpace(last)); ip != nil {
				return ip.String()
			}
		}
	}
	return host
}

func (a *API) fromProxy(host string) bool {
	if len(a.trustedProxies) == 0 {
		return false
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	ip = ip.Unmap()
	for _, p := range a.trustedProxies {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// ipKey is the rate-limit key for the client. IPv6 clients usually get a whole
// /64, so the key is the /64 or anyone could rotate addresses to reset it.
func (a *API) ipKey(r *http.Request) string {
	s := a.clientIP(r)
	ip := net.ParseIP(s)
	if ip == nil {
		return s
	}
	if ip.To4() == nil {
		return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
	}
	return ip.String()
}
