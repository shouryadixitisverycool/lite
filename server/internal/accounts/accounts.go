// Package accounts stores users, their devices and bearer tokens, and server
// invite codes.
package accounts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// Errors returned by Service. HTTP handlers map each to one error code.
var (
	ErrUnauthorized       = errors.New("unauthorized")
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrInvalidInvite      = errors.New("invite code is invalid, expired or already used")
	ErrUsernameTaken      = errors.New("username is taken")
	ErrTooManyInvites     = errors.New("too many unused invite codes")
	ErrNotFound           = errors.New("not found")
)

// ValidationError says which input field is wrong and why.
type ValidationError struct {
	Field string
	Msg   string
}

func (e *ValidationError) Error() string { return e.Field + " " + e.Msg }

const (
	// InviteTTL is how long a server invite code stays valid.
	InviteTTL = 7 * 24 * time.Hour
	// MaxInvites caps the codes one user can create per InviteTTL, used or
	// not, so a stolen account can't mint a steady supply.
	MaxInvites = 10
	// lastSeenEvery limits how often Authenticate writes last_seen_at.
	// Without it every sync request would be a write.
	lastSeenEvery = 5 * time.Minute
	// tokenCacheTTL limits how long Authenticate reuses a validated bearer
	// token in memory before checking Postgres again.
	tokenCacheTTL = 30 * time.Second
	// maxCachedTokens bounds the in-memory bearer token cache.
	maxCachedTokens = 10_000
)

// User is an account.
type User struct {
	ID        uuid.UUID `json:"id"`
	Username  string    `json:"username"`
	CreatedAt time.Time `json:"createdAt"`
}

// Device is a signed-in app install.
type Device struct {
	ID         uuid.UUID `json:"id"`
	Name       string    `json:"name"`
	Platform   string    `json:"platform"`
	CreatedAt  time.Time `json:"createdAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
}

// DeviceInfo is what the app says about itself at login.
type DeviceInfo struct {
	Name     string `json:"name"`
	Platform string `json:"platform"`
}

// Session is the result of a login or registration. Token is shown once and
// never stored.
type Session struct {
	User     User      `json:"user"`
	DeviceID uuid.UUID `json:"deviceId"`
	Token    string    `json:"token"`
}

// Friendship is the friendship Register made between the new user and the
// person who created their invite code. PairRev is the committed
// sync_state.rev of the smaller of the two user IDs, which the live hub needs
// to order friend cache updates (see sync.Notifier).
type Friendship struct {
	FriendID uuid.UUID
	PairRev  int64
}

// Principal is who a bearer token belongs to.
type Principal struct {
	UserID   uuid.UUID
	DeviceID uuid.UUID
}

type cachedToken struct {
	principal Principal
	lastSeen  time.Time
	expiresAt time.Time
}

// Service holds account logic. It is safe for concurrent use.
type Service struct {
	pool      *pgxpool.Pool
	hasher    *hasher
	dummyHash string

	cacheMu         sync.RWMutex
	tokenCache      map[[sha256.Size]byte]cachedToken
	revokeGen       uint64
	cacheTTL        time.Duration
	maxCachedTokens int
	now             func() time.Time
}

// New returns a Service. It computes one throwaway hash up front, used to
// make a login for an unknown username take as long as a wrong password.
func New(ctx context.Context, pool *pgxpool.Pool) (*Service, error) {
	s := &Service{
		pool:            pool,
		hasher:          newHasher(),
		tokenCache:      make(map[[sha256.Size]byte]cachedToken),
		cacheTTL:        tokenCacheTTL,
		maxCachedTokens: maxCachedTokens,
		now:             time.Now,
	}
	h, err := s.hasher.hash(ctx, newToken())
	if err != nil {
		return nil, err
	}
	// If the argon2 parameters are ever raised, accounts with older, cheaper
	// hashes would verify faster than this dummy and become distinguishable
	// by timing. Whoever raises them should also rehash on successful login.
	s.dummyHash = h
	return s, nil
}

// NormalizeUsername lowercases and trims a username so lookups and rate
// limits treat "Sam" and "sam " as the same name.
func NormalizeUsername(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func validateUsername(u string) error {
	if len(u) < 3 || len(u) > 32 {
		return &ValidationError{"username", "must be 3 to 32 characters"}
	}
	for i := range len(u) {
		c := u[i]
		ok := c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_'
		if !ok {
			return &ValidationError{"username", "may only use letters, digits and _"}
		}
	}
	return nil
}

func validatePassword(p string) error {
	if !utf8.ValidString(p) {
		return &ValidationError{"password", "must be valid UTF-8"}
	}
	n := utf8.RuneCountInString(p)
	if n < MinPasswordLen || n > MaxPasswordLen {
		return &ValidationError{"password", fmt.Sprintf("must be %d to %d characters", MinPasswordLen, MaxPasswordLen)}
	}
	return nil
}

func cleanDevice(d DeviceInfo) (DeviceInfo, error) {
	d.Name = strings.TrimSpace(d.Name)
	n := utf8.RuneCountInString(d.Name)
	if !utf8.ValidString(d.Name) || n < 1 || n > 64 {
		return d, &ValidationError{"device.name", "must be 1 to 64 characters"}
	}
	if strings.IndexFunc(d.Name, unicode.IsControl) >= 0 {
		return d, &ValidationError{"device.name", "must not contain control characters"}
	}
	switch d.Platform {
	case "ios", "android", "other":
	default:
		return d, &ValidationError{"device.platform", `must be "ios", "android" or "other"`}
	}
	return d, nil
}

// CheckLogin runs every check on a login that needs no database or hashing.
// Handlers call it before the per-username rate limiter, so a request only gets
// a limiter key if it will cost an argon2 hash. A malformed username or an
// oversized password can't match any account, so it answers
// ErrInvalidCredentials without revealing anything. Login calls it too.
func CheckLogin(username, password string, dev DeviceInfo) error {
	if _, err := cleanDevice(dev); err != nil {
		return err
	}
	if validateUsername(NormalizeUsername(username)) != nil || len(password) > 4*MaxPasswordLen {
		return ErrInvalidCredentials
	}
	return nil
}

// Register creates an account with a server invite code and signs in the
// device it came from. If a user created the code, the new user and that user
// become friends in the same transaction, and the returned Friendship is
// non-nil. Codes made with the admin CLI, codes whose creator was deleted, and
// creators already at sync.MaxFriends give no friendship.
//
// The invite is checked before the username, so someone without a valid code
// can't use this to find out which usernames exist, and before the password is
// hashed, so junk requests can't make the server burn CPU.
func (s *Service) Register(ctx context.Context, inviteCode, username, password string, dev DeviceInfo) (Session, *Friendship, error) {
	username = NormalizeUsername(username)
	if err := validateUsername(username); err != nil {
		return Session{}, nil, err
	}
	if err := validatePassword(password); err != nil {
		return Session{}, nil, err
	}
	dev, err := cleanDevice(dev)
	if err != nil {
		return Session{}, nil, err
	}
	code := normalizeInviteCode(inviteCode)
	if code == "" {
		return Session{}, nil, ErrInvalidInvite
	}
	codeHash := sha(code)

	const usable = `SELECT 1 FROM server_invites WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()`
	var one int
	if err := s.pool.QueryRow(ctx, usable, codeHash).Scan(&one); errors.Is(err, pgx.ErrNoRows) {
		return Session{}, nil, ErrInvalidInvite
	} else if err != nil {
		return Session{}, nil, err
	}

	pwHash, err := s.hasher.hash(ctx, password)
	if err != nil {
		return Session{}, nil, err
	}

	var sess Session
	var friendship *Friendship
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Lock the invite so two registrations can't both use it, and lock its
		// creator's sync_state row so the friend count below can't race a
		// friend invite accept or another registration. Postgres takes the
		// subquery's lock first: sync_state, then the invite. No other path
		// locks an invite and then a sync_state row, so the order can't form a
		// cycle. Every user has a sync_state row (the users_bootstrap_sync_state
		// trigger), so the creator's lock is always taken.
		//
		// The friendship insert later takes KEY SHARE on the creator's users
		// row. CreateInvite locks that row FOR NO KEY UPDATE, not FOR UPDATE,
		// so the two don't conflict. If they did, Register, CreateInvite and
		// RevokeDevice on the creator's device could deadlock.
		var inviterID *uuid.UUID
		if err := tx.QueryRow(ctx,
			`SELECT created_by, (SELECT 1 FROM sync_state WHERE user_id = created_by FOR UPDATE)
			 FROM server_invites
			 WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
			codeHash).Scan(&inviterID, new(*int)); errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		} else if err != nil {
			return err
		}
		u := User{ID: mustV7(), Username: username}
		err := tx.QueryRow(ctx,
			`INSERT INTO users (id, username, password_hash) VALUES ($1, $2, $3)
			 ON CONFLICT (username) DO NOTHING RETURNING created_at`,
			u.ID, u.Username, pwHash).Scan(&u.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUsernameTaken
		} else if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO sync_state (user_id, rev) VALUES ($1, 1) ON CONFLICT (user_id) DO NOTHING`,
			u.ID); err != nil {
			return err
		}
		if inviterID != nil {
			f, err := befriendInviter(ctx, tx, u, *inviterID)
			if err != nil {
				return err
			}
			friendship = f
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO profiles (user_id, display_name, weight_unit, rev, updated_at)
			 VALUES ($1, $2, 'kg', 1, $3) ON CONFLICT (user_id) DO NOTHING`,
			u.ID, u.Username, u.CreatedAt); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`UPDATE server_invites SET used_by = $2, used_at = now() WHERE code_hash = $1`,
			codeHash, u.ID); err != nil {
			return err
		}
		sess, err = createDevice(ctx, tx, u, dev)
		return err
	})
	if err != nil {
		return Session{}, nil, err
	}
	return sess, friendship, nil
}

// befriendInviter makes u and the invite's creator friends in one statement,
// the same rows a friend invite accept writes: two friendship rows and one rev
// bump for each user. It returns nil if the creator is at sync.MaxFriends. The
// caller must already hold the creator's sync_state lock.
func befriendInviter(ctx context.Context, tx pgx.Tx, u User, inviterID uuid.UUID) (*Friendship, error) {
	// An upsert rather than an UPDATE matches how AcceptInvite treats a
	// missing sync_state row, though the users trigger always creates one.
	rows, err := tx.Query(ctx,
		`WITH room AS (
		   SELECT count(*) < $4 AS ok FROM friendships WHERE user_id = $2
		 ), pair AS (
		   INSERT INTO friendships (user_id, friend_id, created_at, since_rev)
		   SELECT v.a, v.b, $3, COALESCE(s.friend_rev, 1)
		   FROM room, (VALUES ($1::uuid, $2::uuid), ($2, $1)) AS v (a, b)
		   LEFT JOIN sync_state s ON s.user_id = v.b
		   WHERE room.ok
		 )
		 INSERT INTO sync_state (user_id, rev)
		 SELECT v.id, 1 FROM room, (VALUES ($1::uuid), ($2)) AS v (id)
		 WHERE room.ok
		 ON CONFLICT (user_id) DO UPDATE SET rev = sync_state.rev + 1
		 RETURNING user_id, rev`,
		u.ID, inviterID, u.CreatedAt.Truncate(time.Millisecond), syncsvc.MaxFriends)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var f *Friendship
	smaller := smallerID(u.ID, inviterID)
	for rows.Next() {
		var id uuid.UUID
		var rev int64
		if err := rows.Scan(&id, &rev); err != nil {
			return nil, err
		}
		if f == nil {
			f = &Friendship{FriendID: inviterID}
		}
		if id == smaller {
			f.PairRev = rev
		}
	}
	return f, rows.Err()
}

func smallerID(a, b uuid.UUID) uuid.UUID {
	if bytes.Compare(a[:], b[:]) <= 0 {
		return a
	}
	return b
}

// Login checks a username and password and signs in a new device.
//
// An unknown username and a wrong password return the same error after the
// same amount of hashing work, so neither the response nor its timing says
// whether the account exists.
func (s *Service) Login(ctx context.Context, username, password string, dev DeviceInfo) (Session, error) {
	if err := CheckLogin(username, password, dev); err != nil {
		return Session{}, err
	}
	username = NormalizeUsername(username)
	dev, _ = cleanDevice(dev)

	var u User
	var pwHash string
	err := s.pool.QueryRow(ctx,
		`SELECT id, username, password_hash, created_at FROM users WHERE username = $1`,
		username).Scan(&u.ID, &u.Username, &pwHash, &u.CreatedAt)
	found := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return Session{}, err
	}
	if !found {
		pwHash = s.dummyHash
	}
	ok, err := s.hasher.verify(ctx, password, pwHash)
	if err != nil {
		return Session{}, err
	}
	if !ok || !found {
		return Session{}, ErrInvalidCredentials
	}
	return createDevice(ctx, s.pool, u, dev)
}

type execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

func createDevice(ctx context.Context, db execer, u User, dev DeviceInfo) (Session, error) {
	sess := Session{User: u, DeviceID: mustV7(), Token: newToken()}
	_, err := db.Exec(ctx,
		`INSERT INTO devices (id, user_id, token_hash, name, platform) VALUES ($1, $2, $3, $4, $5)`,
		sess.DeviceID, u.ID, sha(sess.Token), dev.Name, dev.Platform)
	if err != nil {
		return Session{}, err
	}
	return sess, nil
}

// Authenticate maps a bearer token to its user and device. Valid lookups are
// cached in memory by SHA-256 hash for tokenCacheTTL so request bursts avoid
// hitting Postgres on every call. RevokeDevice invalidates cached tokens at
// once.
func (s *Service) Authenticate(ctx context.Context, token string) (Principal, error) {
	if !wellFormedToken(token) {
		return Principal{}, ErrUnauthorized
	}
	key := shaArray(token)
	p, gen, ok := s.lookupCachedToken(key, s.now())
	if ok {
		return p, nil
	}
	p, lastSeen, err := s.authenticateDB(ctx, key)
	if err != nil {
		return Principal{}, err
	}
	s.storeCachedToken(key, p, lastSeen, s.now(), gen)
	return p, nil
}

// AuthenticateFresh maps a bearer token to its user and device by querying
// Postgres directly, bypassing the in-memory token cache.
func (s *Service) AuthenticateFresh(ctx context.Context, token string) (Principal, error) {
	if !wellFormedToken(token) {
		return Principal{}, ErrUnauthorized
	}
	p, _, err := s.authenticateDB(ctx, shaArray(token))
	if err != nil {
		return Principal{}, err
	}
	return p, nil
}

func (s *Service) authenticateDB(ctx context.Context, key [sha256.Size]byte) (Principal, time.Time, error) {
	var p Principal
	var lastSeen time.Time
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, last_seen_at FROM devices WHERE token_hash = $1`,
		key[:]).Scan(&p.DeviceID, &p.UserID, &lastSeen)
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, time.Time{}, ErrUnauthorized
	} else if err != nil {
		return Principal{}, time.Time{}, err
	}
	now := s.now()
	if now.Sub(lastSeen) > lastSeenEvery {
		// Best effort. A failed write here shouldn't fail the request.
		if _, err := s.pool.Exec(ctx, `UPDATE devices SET last_seen_at = now() WHERE id = $1`, p.DeviceID); err == nil {
			lastSeen = now
		}
	}
	return p, lastSeen, nil
}

func (s *Service) lookupCachedToken(key [sha256.Size]byte, now time.Time) (Principal, uint64, bool) {
	s.cacheMu.RLock()
	defer s.cacheMu.RUnlock()
	if entry, ok := s.tokenCache[key]; ok && now.Before(entry.expiresAt) && now.Sub(entry.lastSeen) <= lastSeenEvery {
		return entry.principal, s.revokeGen, true
	}
	return Principal{}, s.revokeGen, false
}

func (s *Service) storeCachedToken(key [sha256.Size]byte, p Principal, lastSeen, now time.Time, gen uint64) {
	if s.cacheTTL <= 0 || s.maxCachedTokens <= 0 {
		return
	}
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	// Skip caching if any device was revoked while the DB lookup was in flight,
	// so a revoked token cannot populate the cache after deletion.
	if s.revokeGen != gen {
		return
	}
	if _, exists := s.tokenCache[key]; !exists && len(s.tokenCache) >= s.maxCachedTokens {
		for k, e := range s.tokenCache {
			if !now.Before(e.expiresAt) {
				delete(s.tokenCache, k)
			}
		}
		if len(s.tokenCache) >= s.maxCachedTokens {
			target := s.maxCachedTokens - max(1, s.maxCachedTokens/10)
			for k := range s.tokenCache {
				delete(s.tokenCache, k)
				if len(s.tokenCache) <= target {
					break
				}
			}
		}
	}
	s.tokenCache[key] = cachedToken{
		principal: p,
		lastSeen:  lastSeen,
		expiresAt: now.Add(s.cacheTTL),
	}
}

func (s *Service) evictRevokedToken(tokenHash []byte) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.revokeGen++
	if len(tokenHash) == sha256.Size {
		var key [sha256.Size]byte
		copy(key[:], tokenHash)
		delete(s.tokenCache, key)
	}
}

// Me returns the user's account.
func (s *Service) Me(ctx context.Context, userID uuid.UUID) (User, error) {
	u := User{ID: userID}
	err := s.pool.QueryRow(ctx, `SELECT username, created_at FROM users WHERE id = $1`, userID).
		Scan(&u.Username, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	return u, err
}

// Devices lists the user's signed-in devices, newest first.
func (s *Service) Devices(ctx context.Context, userID uuid.UUID) ([]Device, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, name, platform, created_at, last_seen_at FROM devices
		 WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Device, error) {
		var d Device
		err := r.Scan(&d.ID, &d.Name, &d.Platform, &d.CreatedAt, &d.LastSeenAt)
		return d, err
	})
}

// RevokeDevice signs a device out. Its token stops working at once. A user can
// only revoke their own devices; anyone else's ID gives ErrNotFound.
//
// Unused invite codes the device created are deleted too. Codes are shown only
// once, so if a phone is stolen, its owner can't know which codes the thief
// made; revoking the phone is how they kill them.
func (s *Service) RevokeDevice(ctx context.Context, userID, deviceID uuid.UUID) error {
	var tokenHash []byte
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Lock the device first. An invite insert holds a key-share lock on
		// it until commit, so this waits for any CreateInvite in flight, and
		// the delete below then sees its code.
		err := tx.QueryRow(ctx, `SELECT token_hash FROM devices WHERE id = $1 AND user_id = $2 FOR UPDATE`, deviceID, userID).Scan(&tokenHash)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		// Codes before the device: deleting the device sets
		// created_device_id to NULL.
		if _, err := tx.Exec(ctx,
			`DELETE FROM server_invites WHERE created_device_id = $1 AND created_by = $2 AND used_at IS NULL`,
			deviceID, userID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM devices WHERE id = $1`, deviceID)
		return err
	})
	if err != nil {
		return err
	}
	s.evictRevokedToken(tokenHash)
	return nil
}

// CreateInvite makes a server invite code. by is nil for codes made with the
// admin CLI, which have no cap. The code is returned once; only its hash is
// stored.
func (s *Service) CreateInvite(ctx context.Context, by *Principal) (code string, expiresAt time.Time, err error) {
	code = newInviteCode()
	var userID, deviceID *uuid.UUID
	if by != nil {
		userID, deviceID = &by.UserID, &by.DeviceID
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if by != nil {
			// Lock the user so two requests can't both pass the count. NO KEY
			// UPDATE still serializes CreateInvite calls but lets foreign key
			// checks (KEY SHARE) through. With FOR UPDATE, a Register befriending
			// this user, this call and a RevokeDevice of by.DeviceID could wait
			// on each other in a cycle.
			var one int
			if err := tx.QueryRow(ctx, `SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, by.UserID).Scan(&one); err != nil {
				return err
			}
			// Count used codes too. Otherwise redeeming codes frees up the
			// cap and a stolen account can keep minting.
			var n int
			if err := tx.QueryRow(ctx,
				`SELECT count(*) FROM server_invites
				 WHERE created_by = $1 AND created_at > now() - make_interval(secs => $2)`,
				by.UserID, InviteTTL.Seconds()).Scan(&n); err != nil {
				return err
			}
			if n >= MaxInvites {
				return ErrTooManyInvites
			}
		}
		return tx.QueryRow(ctx,
			`INSERT INTO server_invites (code_hash, created_by, created_device_id, expires_at)
			 VALUES ($1, $2, $3, now() + make_interval(secs => $4)) RETURNING expires_at`,
			sha(normalizeInviteCode(code)), userID, deviceID, InviteTTL.Seconds()).Scan(&expiresAt)
	})
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23503" {
		// The device was revoked while this request was running.
		return "", time.Time{}, ErrUnauthorized
	}
	if err != nil {
		return "", time.Time{}, err
	}
	return code, expiresAt, nil
}

func mustV7() uuid.UUID {
	id, err := uuid.NewV7()
	if err != nil {
		panic(err) // only fails if crypto/rand does, which Go treats as fatal anyway
	}
	return id
}
