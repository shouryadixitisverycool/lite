// Package push tells friends' phones what happened: someone started training,
// finished, hit a PR, reacted, commented or accepted an invite. docs/push-notifications.md has the rules.
//
// Sync hands over activities after its transaction commits and never waits.
// One worker writes them to push_events, holds each for a moment so it can be
// grouped or dropped, checks it against the database again and sends it.
package push

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

// Sender delivers one message to one device. FCM is the only one so far.
type Sender interface {
	Send(ctx context.Context, m Message) error
	// ClientConfig is what the app needs to get a token this sender can use.
	ClientConfig() ClientConfig
}

// Message is one push to one device.
type Message struct {
	Token string
	Data  map[string]string
	// TTL is how long the transport keeps trying a phone that's offline.
	TTL time.Duration
}

// RetryError is a failure that may pass, such as an outage or a rate limit.
type RetryError struct {
	Err   error
	After time.Duration // the least time to wait, if the transport said
}

func (e *RetryError) Error() string { return e.Err.Error() }
func (e *RetryError) Unwrap() error { return e.Err }

// DeadTokenError means the token will never work again.
type DeadTokenError struct{ Err error }

func (e *DeadTokenError) Error() string { return e.Err.Error() }
func (e *DeadTokenError) Unwrap() error { return e.Err }

// rule says when an alert goes out.
type rule struct {
	// hold is how long to wait before sending, so a workout started by mistake
	// or a mistyped PR is gone before anyone hears of it.
	hold time.Duration
	// fresh is how old the event may be when the server sends it. It drops what
	// a phone logged offline hours ago, and old alerts after a server outage.
	fresh time.Duration
	// ttl is how long Google keeps trying a phone that's off.
	ttl time.Duration
}

var rules = map[syncsvc.ActivityKind]rule{
	syncsvc.ActivityStarted:  {hold: time.Minute, fresh: 15 * time.Minute, ttl: 30 * time.Minute},
	syncsvc.ActivityPR:       {hold: 5 * time.Minute, fresh: time.Hour, ttl: 12 * time.Hour},
	syncsvc.ActivityFinished: {hold: 0, fresh: time.Hour, ttl: 12 * time.Hour},
	syncsvc.ActivityReaction: {hold: 30 * time.Second, fresh: 24 * time.Hour, ttl: 24 * time.Hour},
	syncsvc.ActivityComment:  {hold: 30 * time.Second, fresh: 24 * time.Hour, ttl: 24 * time.Hour},
	syncsvc.ActivityAnswer:   {hold: 30 * time.Second, fresh: 24 * time.Hour, ttl: 24 * time.Hour},
	syncsvc.ActivityJoined:   {hold: 0, fresh: 24 * time.Hour, ttl: 24 * time.Hour},
}

// Categories are the alerts a user can turn off, in the order the app lists them.
var Categories = []syncsvc.ActivityKind{
	syncsvc.ActivityStarted,
	syncsvc.ActivityFinished,
	syncsvc.ActivityPR,
	syncsvc.ActivityReaction,
	syncsvc.ActivityComment,
	syncsvc.ActivityAnswer,
	syncsvc.ActivityJoined,
}

// firstKinds are what an app shows that doesn't say what it knows. Never add
// one: such an app would wake for it and show nothing.
var firstKinds = Categories[:5]

const (
	maxClockSkew  = 10 * time.Minute // how far ahead a phone's clock may run
	maxAttempts   = 5
	firstRetry    = 30 * time.Second // doubles each time
	idlePoll      = time.Minute
	purgeInterval = 24 * time.Hour
	sendsAtOnce   = 8
	inboxSize     = 256
	eventsPerPass = 50
	keepEvents    = 90 * 24 * time.Hour
	dbTimeout     = 10 * time.Second
	maxTokenLen   = 4096
	maxKinds      = 64
	maxKindLen    = 64
)

// Errors the HTTP handlers map to responses.
var (
	ErrOff             = errors.New("push notifications are off on this server")
	ErrBadToken        = errors.New("token must be 1 to 4096 printable characters")
	ErrBadKinds        = errors.New("kinds must be up to 64 short names")
	ErrUnknownCategory = errors.New("unknown notification category")
	ErrDeviceGone      = errors.New("device is signed out")
)

// Service keeps device tokens and preferences and sends the alerts.
type Service struct {
	pool   *pgxpool.Pool
	sender Sender // nil when push is off
	log    *slog.Logger
	now    func() time.Time
	inbox  chan []syncsvc.Activity
}

// Options are the optional parts of a Service.
type Options struct {
	Sender Sender
	Now    func() time.Time
}

// New creates a Service. Without a Sender it still answers the app, saying
// push is off.
func New(pool *pgxpool.Pool, log *slog.Logger, opts Options) *Service {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Service{
		pool: pool, sender: opts.Sender, log: log, now: opts.Now,
		inbox: make(chan []syncsvc.Activity, inboxSize),
	}
}

// Enabled reports whether alerts can be sent.
func (s *Service) Enabled() bool { return s.sender != nil }

// Settings is what the app asks for before it registers.
type Settings struct {
	Enabled    bool                          `json:"enabled"`
	Firebase   *ClientConfig                 `json:"firebase"`
	Categories map[syncsvc.ActivityKind]bool `json:"categories"`
}

// Settings returns the client config and the user's categories.
func (s *Service) Settings(ctx context.Context, userID uuid.UUID) (Settings, error) {
	out := Settings{Enabled: s.Enabled(), Categories: make(map[syncsvc.ActivityKind]bool, len(Categories))}
	if s.Enabled() {
		cfg := s.sender.ClientConfig()
		out.Firebase = &cfg
	}
	rows, err := s.pool.Query(ctx, `SELECT category FROM push_muted WHERE user_id = $1`, userID)
	if err != nil {
		return out, err
	}
	muted, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return out, err
	}
	for _, c := range Categories {
		out.Categories[c] = !slices.Contains(muted, string(c))
	}
	return out, nil
}

// SetCategories turns categories on or off for every device of the user.
// Categories left out don't change.
func (s *Service) SetCategories(ctx context.Context, userID uuid.UUID, on map[syncsvc.ActivityKind]bool) error {
	for c := range on {
		if !slices.Contains(Categories, c) {
			return ErrUnknownCategory
		}
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		for _, c := range Categories { // a fixed order, so two requests can't deadlock
			enabled, ok := on[c]
			if !ok {
				continue
			}
			sql := `INSERT INTO push_muted (user_id, category) VALUES ($1, $2) ON CONFLICT DO NOTHING`
			if enabled {
				sql = `DELETE FROM push_muted WHERE user_id = $1 AND category = $2`
			}
			if _, err := tx.Exec(ctx, sql, userID, string(c)); err != nil {
				return err
			}
		}
		return nil
	})
}

// SetToken points a signed-in device at a push token. A token belongs to one
// install, so it moves here from any other device row, such as the account
// that was signed in on this phone before. kinds are the alerts the app can
// show, nil if it didn't say. One this server doesn't know is kept, for after
// its next update.
func (s *Service) SetToken(ctx context.Context, deviceID uuid.UUID, token string, kinds []string) error {
	if !s.Enabled() {
		return ErrOff
	}
	if !printable(token, maxTokenLen) {
		return ErrBadToken
	}
	if len(kinds) > maxKinds || slices.ContainsFunc(kinds, func(k string) bool { return !printable(k, maxKindLen) }) {
		return ErrBadKinds
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM push_tokens WHERE token = $1 AND device_id <> $2`, token, deviceID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO push_tokens (device_id, token, kinds) VALUES ($1, $2, $3)
			 ON CONFLICT (device_id) DO UPDATE SET token = EXCLUDED.token, kinds = EXCLUDED.kinds, updated_at = now()`,
			deviceID, token, kinds)
		return err
	})
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23503" {
		return ErrDeviceGone // revoked while this request ran
	}
	return err
}

func printable(t string, maxLen int) bool {
	if t == "" || len(t) > maxLen {
		return false
	}
	for i := range len(t) {
		if t[i] <= ' ' || t[i] > '~' {
			return false
		}
	}
	return true
}

// RecordActivity takes what a sync push did. It never blocks: if the worker is
// that far behind, the alerts are lost and the workout isn't.
func (s *Service) RecordActivity(list []syncsvc.Activity) {
	select {
	case s.inbox <- list:
	default:
		s.log.Warn("push: too busy, dropped alerts", "count", len(list))
	}
}

// Run sends alerts until ctx is cancelled. Alerts still held then are in the
// database, and the next Run picks up those that are still fresh.
func (s *Service) Run(ctx context.Context) {
	if !s.Enabled() {
		return
	}
	defer s.saveInbox()
	if ctx.Err() != nil {
		return
	}
	s.purge(ctx)
	if ctx.Err() != nil {
		return
	}
	purgeTicker := time.NewTicker(purgeInterval)
	defer purgeTicker.Stop()
	for {
		wait, hasWait := s.sendDue(ctx)
		if ctx.Err() != nil {
			return
		}
		if hasWait && wait == 0 {
			select {
			case <-ctx.Done():
				return
			case list := <-s.inbox:
				s.save(ctx, list)
			default:
			}
			continue
		}
		var timer *time.Timer
		var timerCh <-chan time.Time
		if hasWait {
			timer = time.NewTimer(wait)
			timerCh = timer.C
		}
		stopTimer := func() {
			if timer != nil {
				timer.Stop()
			}
		}
		select {
		case <-ctx.Done():
			stopTimer()
			return
		case list := <-s.inbox:
			stopTimer()
			s.save(ctx, list)
		case <-purgeTicker.C:
			stopTimer()
			s.purge(ctx)
		case <-timerCh:
		}
	}
}

func (s *Service) purge(ctx context.Context) {
	dbctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if _, err := s.pool.Exec(dbctx, `DELETE FROM push_events WHERE created_at < $1`, s.now().Add(-keepEvents)); err != nil && ctx.Err() == nil {
		s.log.Warn("push: purge failed", "err", err)
	}
}

// saveInbox stores what sync handed over just before shutdown.
func (s *Service) saveInbox() {
	for {
		select {
		case list := <-s.inbox:
			s.save(context.Background(), list)
		default:
			return
		}
	}
}

// save writes fresh activities to push_events. The unique key drops the ones
// this workout, comment or accepted invite already alerted for. A newer PR keeps a held PR alert fresh.
func (s *Service) save(ctx context.Context, list []syncsvc.Activity) {
	// Shutdown must not cut this short: the alerts exist nowhere else yet.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	now := s.now()
	for _, a := range list {
		r, ok := rules[a.Kind]
		if !ok {
			continue
		}
		at := a.OccurredAt
		if at.After(now) && at.Before(now.Add(maxClockSkew)) {
			at = now
		}
		expires := at.Add(r.fresh)
		if at.After(now) || !expires.After(now) {
			continue
		}
		_, err := s.pool.Exec(ctx,
			`INSERT INTO push_events (kind, actor_id, workout_id, subject_id, due_at, expires_at)
			 VALUES ($1, $2, $3, $4, $5, $6)
			 ON CONFLICT (kind, actor_id, subject_id) DO UPDATE SET expires_at = EXCLUDED.expires_at
			 WHERE push_events.done_at IS NULL AND EXCLUDED.expires_at > push_events.expires_at`,
			string(a.Kind), a.ActorID, a.WorkoutID, a.SubjectID, now.Add(r.hold), expires)
		if err != nil {
			s.log.Warn("push: could not save an alert", "kind", a.Kind, "err", err)
		}
	}
}

type event struct {
	ID        uuid.UUID
	Kind      syncsvc.ActivityKind
	ActorID   uuid.UUID
	WorkoutID uuid.UUID
	SubjectID uuid.UUID
	Expires   time.Time
	WithPR    bool
	Attempts  int
}

// sendDue handles every alert whose time has come and returns how long to
// sleep if nothing new arrives. The second return value is false when the
// queue is empty and Run can sleep until new activity arrives.
func (s *Service) sendDue(ctx context.Context) (time.Duration, bool) {
	for n := 0; ; n++ {
		if n == eventsPerPass {
			return 0, true // let Run save what arrived meanwhile
		}
		// One at a time, because handling an alert can settle another one.
		e, err := s.nextDue(ctx)
		if errors.Is(err, pgx.ErrNoRows) {
			break
		}
		if err != nil {
			if ctx.Err() == nil {
				s.log.Warn("push: could not read alerts", "err", err)
			}
			return idlePoll, true
		}
		if err := s.process(ctx, e); err != nil {
			if ctx.Err() != nil {
				return 0, false
			}
			s.log.Warn("push: alert failed", "kind", e.Kind, "err", err)
			// Push it back, or a row that always fails would block the queue.
			if err := s.retryLater(ctx, e, 0); err != nil {
				return idlePoll, true // the database is in trouble
			}
		}
	}
	dbctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var next *time.Time
	if err := s.pool.QueryRow(dbctx, `SELECT min(due_at) FROM push_events WHERE done_at IS NULL`).Scan(&next); err != nil {
		if ctx.Err() == nil {
			s.log.Warn("push: could not check next alert", "err", err)
		}
		return idlePoll, true
	}
	if next == nil {
		return 0, false
	}
	// At least a second, so a row we can't update doesn't spin the loop.
	return max(next.Sub(s.now()), time.Second), true
}

func (s *Service) nextDue(ctx context.Context) (event, error) {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Finished first: it takes over the workout's pending PR alert.
	rows, err := s.pool.Query(ctx,
		`SELECT id, kind, actor_id, workout_id, subject_id, expires_at, with_pr, attempts
		 FROM push_events WHERE done_at IS NULL AND due_at <= $1
		 ORDER BY kind = 'friendFinished' DESC, due_at LIMIT 1`, s.now())
	if err != nil {
		return event{}, err
	}
	return pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[event])
}

// stillTrue checks that what an alert says is still so, because the workout may
// have been finished, reopened or corrected since. Who may hear about it is
// recipients' job. $1 is the alert's subject: the comment, the user whose invite it
// was, or else the workout.
var stillTrue = map[syncsvc.ActivityKind]string{
	syncsvc.ActivityStarted: `SELECT EXISTS (
		SELECT 1 FROM workouts w
		WHERE w.id = $1 AND w.owner_id = $2 AND w.source = 'app' AND w.finished_at IS NULL
		  AND $3::timestamptz IS NOT NULL)`,
	syncsvc.ActivityFinished: `SELECT EXISTS (
		SELECT 1 FROM workouts w JOIN sets s ON s.workout_id = w.id
		WHERE w.id = $1 AND w.owner_id = $2 AND w.source = 'app' AND w.finished_at IS NOT NULL
		  AND NOT s.deleted AND s.completed_at IS NOT NULL
		  AND $3::timestamptz IS NOT NULL)`,
	// $3 is the oldest set that still counts. The set must also belong to the session: a PR added to last week's workout
	// today was completed after that workout finished.
	syncsvc.ActivityPR: `SELECT EXISTS (
		SELECT 1 FROM workouts w JOIN sets s ON s.workout_id = w.id
		WHERE w.id = $1 AND w.owner_id = $2 AND w.source = 'app'
		  AND NOT s.deleted AND s.pr_kinds <> '{}' AND s.completed_at IS NOT NULL
		  AND EXISTS (SELECT 1 FROM unnest(ARRAY[s.completed_at, s.other_completed_at]) AS side(done_at)
		              WHERE side.done_at >= $3 AND (w.finished_at IS NULL OR w.finished_at >= side.done_at)))`,
	// A reaction to a set or to the whole workout.
	syncsvc.ActivityReaction: `SELECT $3::timestamptz IS NOT NULL AND (EXISTS (
		SELECT 1 FROM reactions r JOIN sets s ON s.id = r.set_id
		WHERE r.workout_id = $1 AND r.owner_id = $2 AND NOT r.removed
		  AND NOT s.deleted AND s.completed_at IS NOT NULL
	) OR EXISTS (
		SELECT 1 FROM workout_reactions r
		WHERE r.workout_id = $1 AND r.owner_id = $2 AND NOT r.removed))`,
	syncsvc.ActivityComment: commentStands,
	syncsvc.ActivityAnswer:  commentStands,
	syncsvc.ActivityJoined: `SELECT $3::timestamptz IS NOT NULL AND EXISTS (
		SELECT 1 FROM friendships f WHERE f.user_id = $1 AND f.friend_id = $2 AND f.invited)`,
}

const commentStands = `SELECT $3::timestamptz IS NOT NULL AND EXISTS (
	SELECT 1 FROM comments c WHERE c.id = $1 AND c.owner_id = $2 AND NOT c.deleted)`

// The users who may hear about an event, as SQL that reads e, the event.
const (
	toFriends = `SELECT f.friend_id
		FROM e JOIN workouts w ON w.id = e.workout_id
		JOIN friendships f ON f.user_id = e.actor_id
		WHERE NOT w.deleted AND NOT w.private`
	// toOwner sends to the workout's owner, if they're still a friend.
	toOwner              = toFriends + ` AND f.friend_id = w.owner_id`
	toOwnerEvenIfPrivate = `SELECT w.owner_id
		FROM e JOIN workouts w ON w.id = e.workout_id
		JOIN friendships f ON f.user_id = e.actor_id AND f.friend_id = w.owner_id
		WHERE NOT w.deleted`
	// toCommenters sends to whoever commented before, as long as they're friends
	// with the workout's owner. The owner isn't: they get the comment alert.
	toCommenters = `SELECT c.owner_id
		FROM e JOIN workouts w ON w.id = e.workout_id
		JOIN comments n ON n.id = e.subject_id AND NOT n.deleted
		JOIN comments c ON c.workout_id = w.id AND NOT c.deleted AND (c.created_at, c.id) < (n.created_at, n.id)
		JOIN friendships f ON f.user_id = w.owner_id AND f.friend_id = c.owner_id
		WHERE NOT w.deleted AND NOT w.private AND c.owner_id NOT IN (e.actor_id, w.owner_id)`
	toInviter = `SELECT f.user_id
		FROM e JOIN friendships f ON f.user_id = e.subject_id AND f.friend_id = e.actor_id AND f.invited`
)

var audience = map[syncsvc.ActivityKind]string{
	syncsvc.ActivityStarted:  toFriends,
	syncsvc.ActivityFinished: toFriends,
	syncsvc.ActivityPR:       toFriends,
	syncsvc.ActivityReaction: toOwnerEvenIfPrivate,
	syncsvc.ActivityComment:  toOwner,
	syncsvc.ActivityAnswer:   toCommenters,
	syncsvc.ActivityJoined:   toInviter,
}

func (s *Service) isStillTrue(ctx context.Context, kind syncsvc.ActivityKind, e event) (bool, error) {
	sql, ok := stillTrue[kind]
	if !ok {
		return false, nil // written by a newer server
	}
	since := s.now().Add(-rules[kind].fresh)
	if kind != e.Kind {
		since = time.Unix(0, 0) // a PR folded into a finish: any PR of the session counts
	}
	var yes bool
	err := s.pool.QueryRow(ctx, sql, e.SubjectID, e.ActorID, since).Scan(&yes)
	return yes, err
}

type device struct {
	ID    uuid.UUID
	Token string
	Kinds []string // nil if the app didn't say
	Muted []string
	// HeardPR means this device already got the workout's PR alert.
	HeardPR bool
}

// wants reports whether the app on this device can show k and its user hasn't
// turned k off.
func (d device) wants(k syncsvc.ActivityKind) bool {
	knows := slices.Contains(d.Kinds, string(k))
	if d.Kinds == nil {
		knows = slices.Contains(firstKinds, k)
	}
	return knows && !slices.Contains(d.Muted, string(k))
}

// recipients returns the devices that may hear about e and haven't yet.
// audience says whose they are. Nobody hears about their own actions, on any of
// their devices.
//
// This is the one place that decides whether someone may still see the
// workout. It runs right before every attempt, so whatever changed while the
// alert was held or waiting for a retry counts. New visibility rules go in
// audience.
func (s *Service) recipients(ctx context.Context, e event) ([]device, error) {
	rows, err := s.pool.Query(ctx,
		`WITH e AS (SELECT $1::uuid AS id, $2::uuid AS actor_id, $3::uuid AS workout_id, $4::uuid AS subject_id)
		 SELECT t.device_id, t.token, t.kinds, ARRAY(SELECT m.category FROM push_muted m WHERE m.user_id = d.user_id),
		        EXISTS (SELECT 1 FROM push_sent x JOIN push_events p ON p.id = x.event_id
		                WHERE x.device_id = d.id AND p.kind = 'friendPr' AND p.actor_id = $2 AND p.subject_id = $3)
		 FROM devices d
		 JOIN push_tokens t ON t.device_id = d.id
		 WHERE d.user_id IN (`+audience[e.Kind]+`)
		   AND NOT EXISTS (SELECT 1 FROM push_sent x WHERE x.event_id = $1 AND x.device_id = d.id)`,
		e.ID, e.ActorID, e.WorkoutID, e.SubjectID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[device])
}

type pendingSend struct {
	device device
	data   map[string]string
}

func (s *Service) process(ctx context.Context, e event) error {
	dbctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	ok, err := s.isStillTrue(dbctx, e.Kind, e)
	if err != nil {
		return err
	}
	if !ok || !s.now().Before(e.Expires) {
		return s.withdraw(dbctx, e)
	}
	if e.Kind == syncsvc.ActivityFinished {
		if e.WithPR, err = s.takeOverPR(dbctx, e); err != nil {
			return err
		}
	}
	devices, err := s.recipients(dbctx, e)
	if err != nil {
		return err
	}
	sends := make([]pendingSend, 0, len(devices))
	for _, d := range devices {
		if data := payload(e, d); data != nil {
			sends = append(sends, pendingSend{device: d, data: data})
		}
	}
	if len(sends) == 0 {
		return s.finish(ctx, e)
	}
	// Count the attempt before sending. If the database can't be written, this
	// fails and nothing is sent, instead of sending the same alert again and again.
	if err := s.retryLater(ctx, e, 0); err != nil {
		return err
	}
	retry, after := s.sendAll(ctx, e, sends)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if retry {
		return s.retryLater(ctx, e, after)
	}
	return s.finish(ctx, e)
}

// withdraw drops an alert that is no longer true or came too late. If nobody got it yet, it's
// forgotten, so the real thing can still alert: a PR after a mistyped one, or a
// reaction put back. A held PR alert it had taken over goes back in the queue,
// for the phones that didn't get this one.
func (s *Service) withdraw(ctx context.Context, e event) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if e.WithPR {
			_, err := tx.Exec(ctx,
				`WITH pr AS (
				   UPDATE push_events SET done_at = NULL
				   WHERE kind = 'friendPr' AND actor_id = $2 AND subject_id = $3
				   RETURNING id
				 )
				 INSERT INTO push_sent (event_id, device_id)
				 SELECT pr.id, x.device_id FROM pr JOIN push_sent x ON x.event_id = $1
				 ON CONFLICT DO NOTHING`,
				e.ID, e.ActorID, e.WorkoutID)
			if err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx,
			`DELETE FROM push_events WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM push_sent WHERE event_id = $1)`, e.ID)
		if err != nil || tag.RowsAffected() > 0 {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE push_events SET done_at = $2 WHERE id = $1`, e.ID, s.now())
		return err
	})
}

// takeOverPR folds the workout's held PR alert into its finished alert, so
// finishing right after a PR buzzes once. It reports whether there is a PR to
// mention.
func (s *Service) takeOverPR(ctx context.Context, e event) (bool, error) {
	var withPR bool
	err := s.pool.QueryRow(ctx,
		`WITH held AS (
		   UPDATE push_events SET done_at = $4
		   WHERE kind = 'friendPr' AND actor_id = $2 AND subject_id = $3 AND done_at IS NULL
		   RETURNING 1
		 )
		 UPDATE push_events SET with_pr = with_pr OR EXISTS (SELECT 1 FROM held)
		 WHERE id = $1 RETURNING with_pr`,
		e.ID, e.ActorID, e.WorkoutID, s.now()).Scan(&withPR)
	if err != nil || !withPR {
		return false, err
	}
	return s.isStillTrue(ctx, syncsvc.ActivityPR, e)
}

// payload is everything Google sees apart from the token: which kind of
// event, and random IDs that mean nothing outside this server. The phone looks
// up the names. Returns nil if this device doesn't want the alert.
func payload(e event, d device) map[string]string {
	wants := d.wants(e.Kind)
	pr := e.WithPR && !d.HeardPR && d.wants(syncsvc.ActivityPR)
	if !wants && !pr {
		return nil
	}
	kind := e.Kind
	if !wants {
		kind = syncsvc.ActivityPR
	}
	data := map[string]string{
		"k": string(kind),
		"a": e.ActorID.String(),
		// The phone drops messages for a session it no longer has, such as
		// after an offline sign-out.
		"d": d.ID.String(),
	}
	if e.WorkoutID != uuid.Nil {
		data["w"] = e.WorkoutID.String()
	}
	if wants && pr {
		data["pr"] = "1"
	}
	return data
}

// sendAll sends e to each planned device and records the ones that are settled.
// It reports whether any should be tried again, and the least time to wait.
func (s *Service) sendAll(ctx context.Context, e event, sends []pendingSend) (retry bool, after time.Duration) {
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, sendsAtOnce)
	for _, item := range sends {
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			err := s.sender.Send(ctx, Message{Token: item.device.Token, Data: item.data, TTL: rules[e.Kind].ttl})
			if r, ok := errors.AsType[*RetryError](err); ok {
				mu.Lock()
				retry, after = true, max(after, r.After)
				mu.Unlock()
				if ctx.Err() == nil {
					s.log.Warn("push: send failed, may retry", "kind", e.Kind, "attempt", e.Attempts+1, "err", err)
				}
				return
			}
			s.settle(ctx, e, item.device, err)
		})
	}
	wg.Wait()
	return retry, after
}

// settle records that a device needs no more attempts and forgets its token if
// it's dead.
func (s *Service) settle(ctx context.Context, e event, d device, sendErr error) {
	// Google may already have the message, so record it even during shutdown.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	if _, ok := errors.AsType[*DeadTokenError](sendErr); ok {
		// Only this token: the app may have registered a new one meanwhile.
		if _, err := s.pool.Exec(ctx, `DELETE FROM push_tokens WHERE device_id = $1 AND token = $2`, d.ID, d.Token); err != nil {
			s.log.Warn("push: could not remove a dead token", "device_id", d.ID, "err", err)
		}
		s.log.Info("push: removed a dead token", "device_id", d.ID)
	} else if sendErr != nil {
		s.log.Error("push: send refused", "kind", e.Kind, "device_id", d.ID, "err", sendErr)
	}
	if _, err := s.pool.Exec(ctx, `INSERT INTO push_sent (event_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, e.ID, d.ID); err != nil {
		s.log.Warn("push: could not record a send", "err", err)
	}
}

func (s *Service) finish(ctx context.Context, e event) error {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	_, err := s.pool.Exec(ctx, `UPDATE push_events SET done_at = $2 WHERE id = $1`, e.ID, s.now())
	return err
}

// retryLater counts this attempt and schedules the next one. When there is no
// time or attempt left for a next one, it marks the alert done.
func (s *Service) retryLater(ctx context.Context, e event, after time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	attempts := e.Attempts + 1
	now := s.now()
	due := now.Add(max(firstRetry<<e.Attempts, after))
	var done *time.Time
	if attempts >= maxAttempts || !due.Before(e.Expires) {
		done = &now
	}
	_, err := s.pool.Exec(ctx,
		`UPDATE push_events SET attempts = $2, due_at = $3, done_at = $4 WHERE id = $1`,
		e.ID, attempts, due, done)
	return err
}
