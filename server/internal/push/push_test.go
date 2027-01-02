package push

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shouryadixitisverycool/lite/server/internal/accounts"
	"github.com/shouryadixitisverycool/lite/server/internal/db"
	"github.com/shouryadixitisverycool/lite/server/internal/dbtest"
	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
)

type fakeSender struct {
	mu   sync.Mutex
	sent []Message
	fail map[string]error // by token
}

func (f *fakeSender) ClientConfig() ClientConfig { return ClientConfig{ProjectID: "lite-demo"} }

func (f *fakeSender) Send(_ context.Context, m Message) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail[m.Token]; err != nil {
		return err
	}
	f.sent = append(f.sent, m)
	return nil
}

type user struct {
	id, device uuid.UUID
	token      string
}

// allKinds is what the newest app says it knows.
var allKinds = func() (out []string) {
	for _, c := range Categories {
		out = append(out, string(c))
	}
	return out
}()

type world struct {
	t                 *testing.T
	pool              *pgxpool.Pool
	acc               *accounts.Service
	sync              *syncsvc.Service
	push              *Service
	sender            *fakeSender
	now               time.Time
	alice, bob, carol user // alice is friends with both, who aren't friends with each other
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Parallel()
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	pool, err := db.Open(ctx, dbtest.NewDatabase(t), log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, log); err != nil {
		t.Fatal(err)
	}
	w := &world{t: t, pool: pool, now: time.Now().UTC().Truncate(time.Millisecond), sender: &fakeSender{fail: map[string]error{}}}
	if w.acc, err = accounts.New(ctx, pool); err != nil {
		t.Fatal(err)
	}
	w.restart()
	w.alice, w.bob, w.carol = w.user("alice"), w.user("bob"), w.user("carol")
	w.befriend(w.alice, w.bob)
	w.befriend(w.alice, w.carol)
	w.restart() // forgets the alerts about the invites
	return w
}

func (w *world) check(err error) {
	w.t.Helper()
	if err != nil {
		w.t.Fatal(err)
	}
}

// restart replaces the push and sync services, as a server restart does.
func (w *world) restart() {
	clock := func() time.Time { return w.now }
	w.push = New(w.pool, slog.New(slog.DiscardHandler), Options{Sender: w.sender, Now: clock})
	w.sync = syncsvc.New(w.pool, syncsvc.Options{Activity: w.push, Now: clock})
}

func (w *world) user(name string) user {
	w.t.Helper()
	ctx := context.Background()
	code, _, err := w.acc.CreateInvite(ctx, nil, false)
	w.check(err)
	s, _, err := w.acc.Register(ctx, code, name, "correct horse battery", accounts.DeviceInfo{Name: "Phone", Platform: "android"})
	w.check(err)
	u := user{id: s.User.ID, device: s.DeviceID, token: "token-" + name}
	w.check(w.push.SetToken(ctx, u.device, u.token, allKinds))
	return u
}

func (w *world) befriend(a, b user) {
	w.t.Helper()
	inv, err := w.sync.CreateInvite(context.Background(), a.id, "https://example.test")
	w.check(err)
	_, err = w.sync.AcceptInvite(context.Background(), b.id, inv.Token)
	w.check(err)
}

type fields map[string]any

func op(entity string, id uuid.UUID, f fields) syncsvc.RawOp {
	quote := func(s string) json.RawMessage { return json.RawMessage(`"` + s + `"`) }
	o := syncsvc.RawOp{OpID: uuid.Must(uuid.NewV7()), Entity: quote(entity), ID: quote(id.String()), Kind: quote("delete")}
	if f != nil {
		o.Kind, o.HasFld = quote("upsert"), true
		o.Fields, _ = json.Marshal(f)
	}
	return o
}

func (w *world) do(u user, ops ...syncsvc.RawOp) {
	w.t.Helper()
	res, err := w.sync.Push(context.Background(), u.id, u.device, ops)
	w.check(err)
	for _, r := range res.Results {
		if r.Status != "applied" {
			w.t.Fatalf("op %s: %s %s", r.Status, r.Code, r.Message)
		}
	}
}

func (w *world) ago(d time.Duration) string { return w.now.Add(-d).Format(time.RFC3339Nano) }

// workout is a started workout with one exercise.
type workout struct{ id, entry uuid.UUID }

func (w *world) start(extra fields) (workout, []syncsvc.RawOp) {
	x := workout{id: uuid.New(), entry: uuid.New()}
	f := fields{"title": "Push day", "startedAt": w.ago(0)}
	maps.Copy(f, extra)
	return x, []syncsvc.RawOp{
		op("workout", x.id, f),
		op("exerciseEntry", x.entry, fields{"workoutId": x.id, "exerciseId": uuid.New(), "position": 0}),
	}
}

func (x workout) set(id uuid.UUID, completedAt string, prKinds ...string) syncsvc.RawOp {
	if prKinds == nil {
		prKinds = []string{}
	}
	return op("set", id, fields{"workoutId": x.id, "entryId": x.entry, "position": 0,
		"weightG": 100000, "reps": 5, "completedAt": completedAt, "prKinds": prKinds})
}

func reactionOp(by user, x workout, set uuid.UUID, removed bool) syncsvc.RawOp {
	return op("reaction", syncsvc.SetReactionID(by.id, set), fields{"workoutId": x.id, "setId": set, "removed": removed})
}

// after moves the clock, runs the worker and returns what it sent as sorted
// "user kind" strings, with "+pr" when the message mentions one.
func (w *world) after(d time.Duration) []string {
	w.t.Helper()
	w.push.saveInbox()
	w.now = w.now.Add(d)
	w.push.sendDue(context.Background())
	out := []string{}
	for _, m := range w.sender.sent {
		s := strings.TrimPrefix(m.Token, "token-") + " " + m.Data["k"]
		if m.Data["pr"] != "" {
			s += "+pr"
		}
		out = append(out, s)
	}
	w.sender.sent = nil
	slices.Sort(out)
	return out
}

func (w *world) want(what string, got []string, want ...string) {
	w.t.Helper()
	if !slices.Equal(got, want) {
		w.t.Fatalf("%s: sent %q, want %q", what, got, want)
	}
}

func TestStartedAndFinished(t *testing.T) {
	w := newWorld(t)
	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.want("right away", w.after(30*time.Second))
	w.push.saveInbox()
	w.now = w.now.Add(31 * time.Second)
	w.push.sendDue(context.Background())
	if len(w.sender.sent) != 2 {
		t.Fatalf("sent %d messages, want one each to bob and carol", len(w.sender.sent))
	}
	for _, m := range w.sender.sent {
		dev := w.bob.device
		if m.Token == w.carol.token {
			dev = w.carol.device
		}
		// Everything Google sees. Adding a field here means updating docs/push-notifications.md.
		want := map[string]string{"k": "friendStarted", "a": w.alice.id.String(), "w": x.id.String(), "d": dev.String()}
		if !maps.Equal(m.Data, want) || m.TTL != 30*time.Minute {
			t.Errorf("message %v, TTL %s; want %v", m.Data, m.TTL, want)
		}
	}
	w.sender.sent = nil

	w.do(w.alice, x.set(uuid.New(), w.ago(0)))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("finished", w.after(0), "bob friendFinished", "carol friendFinished")

	// Reopening, finishing again and editing stay quiet.
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": nil}))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0), "title": "Legs"}))
	w.want("finished again", w.after(time.Hour/2))
}

func TestNotWorthAnAlert(t *testing.T) {
	w := newWorld(t)

	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.do(w.alice, op("workout", x.id, nil))
	w.want("discarded within the minute", w.after(2*time.Minute))

	x, ops = w.start(fields{"startedAt": w.ago(4 * time.Hour)})
	w.do(w.alice, append(ops, x.set(uuid.New(), w.ago(3*time.Hour), "weight"),
		op("workout", x.id, fields{"finishedAt": w.ago(2 * time.Hour)}))...)
	w.want("trained offline, synced hours later", w.after(10*time.Minute))

	x, ops = w.start(fields{"source": "hevy", "finishedAt": w.ago(0)})
	w.do(w.alice, append(ops, x.set(uuid.New(), w.ago(0), "weight"))...)
	w.want("Hevy import", w.after(10*time.Minute))

	x, ops = w.start(nil)
	w.do(w.alice, append(ops, op("workout", x.id, fields{"finishedAt": w.ago(0)}))...)
	w.want("finished with no sets", w.after(10*time.Minute))

	_, ops = w.start(fields{"startedAt": w.now.Add(time.Hour).Format(time.RFC3339Nano)})
	w.do(w.alice, ops...)
	w.want("clock an hour ahead", w.after(10*time.Minute))

	// Last week's workout: a recompute, then a set added in the history editor.
	x, ops = w.start(fields{"startedAt": w.ago(7 * 24 * time.Hour)})
	set := uuid.New()
	w.do(w.alice, append(ops, x.set(set, w.ago(7*24*time.Hour)), op("workout", x.id, fields{"finishedAt": w.ago(6 * 24 * time.Hour)}))...)
	w.do(w.alice, op("set", set, fields{"prKinds": []string{"weight"}}))
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.want("edits to an old workout", w.after(10*time.Minute))

	// The app moves the end of a workout left running back to its last set.
	// One finished two days ago, and one whose finish just went out.
	for finished, want := range map[time.Duration][]string{
		48 * time.Hour: nil,
		0:              {"bob friendFinished", "carol friendFinished"},
	} {
		lastSet := w.ago(finished + 4*time.Hour)
		x, ops = w.start(fields{"startedAt": w.ago(finished + 5*time.Hour)})
		w.do(w.alice, append(ops, x.set(uuid.New(), lastSet), op("workout", x.id, fields{"finishedAt": w.ago(finished)}))...)
		w.want("left running", w.after(0), want...)
		w.do(w.alice, op("workout", x.id, fields{"finishedAt": lastSet}))
		w.want("its end moved back", w.after(10*time.Minute))
	}
}

func TestPRs(t *testing.T) {
	w := newWorld(t)
	quietStart := func() workout {
		x, ops := w.start(nil)
		w.do(w.alice, ops...)
		w.after(2 * time.Minute)
		return x
	}

	x := quietStart()
	for range 4 {
		w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight", "oneRm"))
		w.now = w.now.Add(time.Minute)
	}
	w.want("four PRs", w.after(5*time.Minute), "bob friendPr", "carol friendPr")
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "reps"))
	w.want("a later PR in the same workout", w.after(10*time.Minute))

	x = quietStart()
	typo := uuid.New()
	w.do(w.alice, x.set(typo, w.ago(0), "weight"))
	w.do(w.alice, op("set", typo, fields{"completedAt": nil, "prKinds": []string{}}))
	w.want("mistyped PR, undone", w.after(6*time.Minute))
	w.do(w.alice, x.set(typo, w.ago(0), "weight"))
	w.want("a real one after it", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// A recompute during a live workout sends prKinds alone.
	x = quietStart()
	set := uuid.New()
	w.do(w.alice, x.set(set, w.ago(0)))
	w.do(w.alice, op("set", set, fields{"prKinds": []string{"weight"}}))
	w.want("recompute", w.after(6*time.Minute))

	// Ticked first, then corrected to what was really lifted.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(0)))
	w.do(w.alice, op("set", set, fields{"weightG": 120000, "prKinds": []string{"weight"}}))
	w.want("corrected into a PR", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// The second side of a split set earns the record. Its first side was logged
	// too long ago to alert anyone.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(57*time.Minute)), op("set", set, fields{"side": "left", "otherWeightG": 100000, "otherReps": 8}))
	w.do(w.alice, op("set", set, fields{"otherCompletedAt": w.ago(0), "prKinds": []string{"reps"}}))
	w.want("PR on the second side", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// The second side is corrected into a record. It counts from that side's
	// time, even though the first side is too old.
	for _, fix := range []fields{
		{"otherReps": 12, "prKinds": []string{"reps"}},
		{"otherWeightG": 120000, "prKinds": []string{"weight"}},
	} {
		x = quietStart()
		set = uuid.New()
		w.do(w.alice, x.set(set, w.ago(90*time.Minute)), op("set", set, fields{"side": "left", "otherWeightG": 100000, "otherReps": 8}))
		w.do(w.alice, op("set", set, fields{"otherCompletedAt": w.ago(0)}))
		w.do(w.alice, op("set", set, fix))
		w.want("second side corrected into a PR", w.after(6*time.Minute), "bob friendPr", "carol friendPr")
	}

	// Adding a side after the finish doesn't take back the first one's record.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(0), "weight"))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.now = w.now.Add(time.Minute)
	w.do(w.alice, op("set", set, fields{"side": "left", "otherWeightG": 90000, "otherReps": 5, "otherCompletedAt": w.ago(0)}))
	w.want("side added after the finish", w.after(6*time.Minute), "bob friendFinished+pr", "carol friendFinished+pr")

	// A record that only the later side earned is an edit to the history.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(0)))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("the finish", w.after(6*time.Minute), "bob friendFinished", "carol friendFinished")
	w.do(w.alice, op("set", set, fields{"side": "left", "otherWeightG": 120000, "otherReps": 5, "otherCompletedAt": w.ago(0), "prKinds": []string{"weight"}}))
	w.want("a record on a side added after the finish", w.after(6*time.Minute))
	w.do(w.alice, op("set", set, fields{"otherReps": 8, "prKinds": []string{"weight", "reps"}}))
	w.want("then corrected", w.after(6*time.Minute))

	// A second side logged in the session still counts when it's corrected later.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(time.Minute)))
	w.do(w.alice, op("set", set, fields{"side": "left", "otherWeightG": 100000, "otherReps": 8, "otherCompletedAt": w.ago(0)}))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("the finish before a correction", w.after(6*time.Minute), "bob friendFinished", "carol friendFinished")
	w.do(w.alice, op("set", set, fields{"otherReps": 12, "prKinds": []string{"reps"}}))
	w.want("second side corrected after the finish", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// Unticking the second side sends the first one's records along, but it's no new lift.
	x = quietStart()
	set = uuid.New()
	w.do(w.alice, x.set(set, w.ago(time.Minute)))
	w.do(w.alice, op("set", set, fields{"side": "left", "otherWeightG": 100000, "otherReps": 8, "otherCompletedAt": w.ago(0)}))
	w.do(w.alice, op("set", set, fields{"otherCompletedAt": nil, "prKinds": []string{"weight"}}))
	w.want("second side unticked", w.after(6*time.Minute))

	// The held PR is undone, and a set ticked before it is corrected into one.
	x = quietStart()
	early, late := uuid.New(), uuid.New()
	w.do(w.alice, x.set(early, w.ago(time.Minute)), x.set(late, w.ago(0), "weight"))
	w.push.saveInbox()
	w.do(w.alice, op("set", late, fields{"completedAt": nil, "prKinds": []string{}}))
	w.do(w.alice, op("set", early, fields{"type": "drop", "prKinds": []string{"weight"}}))
	w.want("an earlier set is the PR", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// Undoing a PR and correcting an old set into one doesn't make the old one new.
	x = quietStart()
	early, late = uuid.New(), uuid.New()
	w.do(w.alice, x.set(early, w.ago(58*time.Minute)), x.set(late, w.ago(0), "weight"))
	w.push.saveInbox()
	w.do(w.alice, op("set", late, fields{"completedAt": nil, "prKinds": []string{}}))
	w.do(w.alice, op("set", early, fields{"weightG": 120000, "prKinds": []string{"weight"}}))
	w.want("too old by the time it's due", w.after(6*time.Minute))

	// An old PR and a new one, synced together after a spell without signal.
	x = quietStart()
	w.do(w.alice, x.set(uuid.New(), w.ago(57*time.Minute), "weight"), x.set(uuid.New(), w.ago(5*time.Minute), "reps"))
	w.want("the newer PR counts", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// A PR that synced too late doesn't silence the next one.
	x = quietStart()
	w.do(w.alice, x.set(uuid.New(), w.ago(57*time.Minute), "weight"))
	w.want("expired while held", w.after(6*time.Minute))
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "reps"))
	w.want("a fresh PR after it", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// Carol hears of the PR, bob's send fails, and the finish takes the PR over.
	x = quietStart()
	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("503")}
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.want("carol gets the PR", w.after(5*time.Minute), "carol friendPr")
	clear(w.sender.fail)
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("only bob still needs it", w.after(0), "bob friendFinished+pr", "carol friendFinished")

	// The finish and its PR come due together, as after a short outage.
	x = quietStart()
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("both due at once", w.after(6*time.Minute), "bob friendFinished+pr", "carol friendFinished+pr")

	// The finish fails and the workout is reopened before the retry.
	outage := &RetryError{Err: errors.New("503")}
	x = quietStart()
	w.sender.fail[w.bob.token], w.sender.fail[w.carol.token] = outage, outage
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("outage", w.after(0))
	clear(w.sender.fail)
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": nil}))
	w.want("the PR still goes out", w.after(6*time.Minute), "bob friendPr", "carol friendPr")

	// Same, but carol already got the finish: finishing again tells nobody twice.
	x = quietStart()
	w.sender.fail[w.bob.token] = outage
	w.do(w.alice, x.set(uuid.New(), w.ago(0)))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("bob's send fails", w.after(0), "carol friendFinished")
	clear(w.sender.fail)
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": nil}))
	w.want("reopened", w.after(time.Minute))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("finished again", w.after(time.Minute))

	// Same with a PR in the finish: bob still hears of the PR, carol already has.
	x = quietStart()
	w.sender.fail[w.bob.token] = outage
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("bob's send fails again", w.after(0), "carol friendFinished+pr")
	clear(w.sender.fail)
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": nil}))
	w.want("bob's PR", w.after(6*time.Minute), "bob friendPr")
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("finished for good", w.after(10*time.Minute))

	// A PR on the last set: one buzz, following each friend's choices.
	ctx := context.Background()
	w.check(w.push.SetCategories(ctx, w.carol.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityFinished: false}))
	last := func() {
		x := quietStart()
		w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
		w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	}
	last()
	w.want("PR then finish", w.after(0), "bob friendFinished+pr", "carol friendPr")
	w.want("the held PR alert", w.after(10*time.Minute))
	w.check(w.push.SetCategories(ctx, w.bob.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityPR: false}))
	w.check(w.push.SetCategories(ctx, w.carol.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityPR: false}))
	last()
	w.want("PRs muted", w.after(0), "bob friendFinished")
}

func TestReactions(t *testing.T) {
	w := newWorld(t)
	x, ops := w.start(nil)
	s1, s2 := uuid.New(), uuid.New()
	w.do(w.alice, append(ops, x.set(s1, w.ago(0), "weight"), x.set(s2, w.ago(0), "reps"))...)
	w.after(10 * time.Minute)

	w.do(w.bob, reactionOp(w.bob, x, s1, false))
	w.do(w.bob, reactionOp(w.bob, x, s1, true))
	w.want("tapped by mistake", w.after(time.Minute))
	w.do(w.bob, reactionOp(w.bob, x, s1, false), reactionOp(w.bob, x, s2, false))
	w.want("two taps", w.after(time.Minute), "alice reaction")
	w.do(w.bob, reactionOp(w.bob, x, s1, true))
	w.do(w.bob, reactionOp(w.bob, x, s1, false))
	w.want("off and on again", w.after(time.Minute))
	w.do(w.carol, reactionOp(w.carol, x, s1, false))
	w.want("another friend", w.after(time.Minute), "alice reaction")

	// A reaction to the whole workout counts like one to a set.
	whole := func(removed bool) syncsvc.RawOp {
		return op("reaction", syncsvc.WorkoutReactionID(w.bob.id, x.id), fields{"workoutId": x.id, "emoji": "🔥", "removed": removed})
	}
	x, ops = w.start(nil)
	s3 := uuid.New()
	w.do(w.alice, append(ops, x.set(s3, w.ago(0)))...)
	w.after(10 * time.Minute)
	w.do(w.bob, whole(false))
	w.do(w.bob, whole(true))
	w.want("whole workout, tapped by mistake", w.after(time.Minute))
	w.do(w.bob, whole(false), reactionOp(w.bob, x, s3, false))
	w.want("whole workout and a set", w.after(time.Minute), "alice reaction")
}

func TestComments(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.after(2 * time.Minute)
	comment := func(id uuid.UUID) syncsvc.RawOp {
		return op("comment", id, fields{"workoutId": x.id, "text": "Nice one"})
	}

	first := uuid.New()
	w.do(w.bob, comment(first))
	w.want("held", w.after(29*time.Second))
	w.now = w.now.Add(time.Second)
	w.push.sendDue(ctx)
	if len(w.sender.sent) != 1 {
		t.Fatalf("sent %d messages, want one to alice", len(w.sender.sent))
	}
	// Everything Google sees: never the comment's text.
	want := map[string]string{"k": "comment", "a": w.bob.id.String(), "w": x.id.String(), "d": w.alice.device.String()}
	if m := w.sender.sent[0]; m.Token != w.alice.token || !maps.Equal(m.Data, want) || m.TTL != 24*time.Hour {
		t.Errorf("message %+v, want %v to alice", m, want)
	}
	w.sender.sent = nil
	w.do(w.bob, comment(first))
	w.want("the same comment sent again", w.after(time.Minute))

	w.do(w.bob, comment(uuid.New()))
	w.want("a later comment", w.after(time.Minute), "alice comment")
	w.do(w.bob, comment(uuid.New()), comment(uuid.New()))
	w.now = w.now.Add(time.Millisecond)
	w.do(w.carol, comment(uuid.New()))
	w.want("each comment is its own alert", w.after(time.Minute), "alice comment", "alice comment", "alice comment", "bob answer")

	w.do(w.alice, comment(uuid.New()))
	w.want("the owner's own comment", w.after(time.Minute), "bob answer", "carol answer")
	w.check(w.push.SetCategories(ctx, w.carol.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityAnswer: false}))

	// The author and the workout's owner can both delete one.
	for _, by := range []user{w.bob, w.alice} {
		gone := uuid.New()
		w.do(w.bob, comment(gone), comment(uuid.New()))
		w.push.saveInbox()
		w.do(by, op("comment", gone, nil))
		w.want("one of two deleted while held", w.after(time.Minute), "alice comment")
	}

	w.sender.fail[w.alice.token] = &RetryError{Err: errors.New("503")}
	gone := uuid.New()
	w.do(w.bob, comment(gone))
	w.want("alice's send fails", w.after(time.Minute))
	clear(w.sender.fail)
	w.do(w.bob, op("comment", gone, nil))
	w.want("deleted before the retry", w.after(time.Minute))

	w.check(w.push.SetCategories(ctx, w.alice.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityComment: false}))
	w.do(w.bob, comment(uuid.New()))
	w.want("switched off", w.after(time.Minute))
	w.check(w.push.SetCategories(ctx, w.alice.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityComment: true}))
	w.want("switched on again", w.after(time.Minute))

	w.do(w.bob, comment(uuid.New()))
	w.push.saveInbox()
	w.check(w.sync.Unfriend(ctx, w.bob.id, w.alice.id))
	w.want("unfriended while held", w.after(time.Minute))

	w.do(w.carol, comment(uuid.New()))
	w.push.saveInbox()
	w.do(w.alice, op("workout", x.id, nil))
	w.want("workout deleted while held", w.after(time.Minute))
}

// TestAnswers comments on a workout that others already commented on.
func TestAnswers(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	dave, eve := w.user("dave"), w.user("eve")
	w.befriend(w.alice, dave)
	w.befriend(w.alice, eve) // never comments
	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.after(2 * time.Minute)
	say := func(by user) uuid.UUID {
		id := uuid.New()
		w.now = w.now.Add(time.Second)
		w.do(by, op("comment", id, fields{"workoutId": x.id, "text": "Nice one"}))
		return id
	}

	bobs := say(w.bob)
	say(w.carol)
	// Bob was first, so Bob's comment isn't an answer to Carol's.
	w.want("bob, then carol", w.after(time.Minute), "alice comment", "alice comment", "bob answer")

	// In the same millisecond, the ID decides who was first, like in the app.
	y, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.after(2 * time.Minute)
	low, high := uuid.MustParse("00000000-0000-4000-8000-000000000001"), uuid.MustParse("00000000-0000-4000-8000-000000000002")
	w.do(w.bob, op("comment", low, fields{"workoutId": y.id, "text": "Nice one"}))
	w.do(w.carol, op("comment", high, fields{"workoutId": y.id, "text": "Nice one"}))
	w.want("both at once", w.after(time.Minute), "alice comment", "alice comment", "bob answer")

	// Bob and Carol aren't friends, but both can see the workout.
	davesID := say(dave)
	w.push.saveInbox()
	w.now = w.now.Add(time.Minute)
	w.push.sendDue(ctx)
	var seen []string
	for _, m := range w.sender.sent {
		if m.Data["k"] != "answer" {
			continue
		}
		dev := map[string]user{w.bob.token: w.bob, w.carol.token: w.carol}[m.Token].device
		want := map[string]string{"k": "answer", "a": dave.id.String(), "w": x.id.String(), "d": dev.String()}
		if !maps.Equal(m.Data, want) || m.TTL != 24*time.Hour {
			t.Errorf("message %+v, want %v", m, want)
		}
		seen = append(seen, m.Token)
	}
	if len(seen) != 2 {
		t.Fatalf("answer sent to %q, want bob and carol", seen)
	}
	w.sender.sent = nil

	w.do(w.bob, op("comment", bobs, nil))
	w.do(dave, op("comment", davesID, nil))
	say(w.alice)
	w.want("those who took theirs back", w.after(time.Minute), "carol answer")

	gone := say(w.alice)
	w.push.saveInbox()
	w.do(w.alice, op("comment", gone, nil))
	w.want("answer deleted while held", w.after(time.Minute))
	// It can also go between the first look at the alert and sending it.
	devices, err := w.push.recipients(ctx, event{ID: uuid.New(), Kind: syncsvc.ActivityAnswer, ActorID: w.alice.id, WorkoutID: x.id, SubjectID: gone})
	if err != nil || len(devices) != 0 {
		t.Errorf("deleted answer: %v, %v", devices, err)
	}

	// Ending the friendship deletes what Eve wrote.
	say(eve)
	w.push.saveInbox()
	w.check(w.sync.Unfriend(ctx, eve.id, w.alice.id))
	w.want("author unfriended alice while held", w.after(time.Minute))

	say(w.bob)
	w.push.saveInbox()
	w.check(w.sync.Unfriend(ctx, w.carol.id, w.alice.id))
	w.want("carol unfriended alice while held", w.after(time.Minute), "alice comment")

	say(w.alice)
	w.push.saveInbox()
	w.do(w.alice, op("workout", x.id, fields{"private": true}))
	w.want("private while held", w.after(time.Minute))
}

func TestJoined(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	w.befriend(w.bob, w.carol)
	w.push.saveInbox()
	w.push.sendDue(ctx)
	if len(w.sender.sent) != 1 {
		t.Fatalf("sent %d messages, want one to bob", len(w.sender.sent))
	}
	want := map[string]string{"k": "joined", "a": w.carol.id.String(), "d": w.bob.device.String()}
	if m := w.sender.sent[0]; m.Token != w.bob.token || !maps.Equal(m.Data, want) || m.TTL != 24*time.Hour {
		t.Errorf("message %+v, want %v to bob", m, want)
	}
	w.sender.sent = nil

	dave := w.user("dave")
	w.check(w.push.SetCategories(ctx, dave.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityJoined: false}))
	w.befriend(dave, w.bob)
	w.want("switched off", w.after(0))

	w.befriend(w.alice, dave)
	w.push.saveInbox()
	w.check(w.sync.Unfriend(ctx, dave.id, w.alice.id))
	w.want("unfriended before it went out", w.after(0))
	w.befriend(w.alice, dave)
	w.want("accepted again after an alert nobody got", w.after(0), "alice joined")

	w.check(w.sync.Unfriend(ctx, dave.id, w.alice.id))
	eve := w.user("eve")
	w.befriend(w.alice, eve)
	w.push.saveInbox()
	w.check(w.sync.Unfriend(ctx, eve.id, w.alice.id))
	w.befriend(eve, w.alice)
	w.want("invited the other way while held", w.after(0), "eve joined")

	w.befriend(w.carol, dave)
	w.want("the other way round", w.after(0), "carol joined")

	// Bob got this one at the start of the test, so it isn't news again.
	w.check(w.sync.Unfriend(ctx, w.bob.id, w.carol.id))
	w.befriend(w.bob, w.carol)
	w.want("accepted again", w.after(0))

	// The friendship can end between the first look at the alert and sending it.
	w.check(w.sync.Unfriend(ctx, w.bob.id, w.carol.id))
	devices, err := w.push.recipients(ctx, event{ID: uuid.New(), Kind: syncsvc.ActivityJoined, ActorID: w.carol.id, SubjectID: w.bob.id})
	if err != nil || len(devices) != 0 {
		t.Errorf("no longer friends: %v, %v", devices, err)
	}
	w.befriend(w.carol, w.bob)
	devices, err = w.push.recipients(ctx, event{ID: uuid.New(), Kind: syncsvc.ActivityJoined, ActorID: w.carol.id, SubjectID: w.bob.id})
	if err != nil || len(devices) != 0 {
		t.Errorf("friends again, but carol did the inviting: %v, %v", devices, err)
	}
}

// TestKinds sends a phone only the alerts its app can show.
func TestKinds(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.after(2 * time.Minute)
	say := func(by user) {
		w.now = w.now.Add(time.Second)
		w.do(by, op("comment", uuid.New(), fields{"workoutId": x.id, "text": "Nice one"}))
	}
	say(w.bob)
	w.after(time.Minute)

	// An app that doesn't say knows the first five.
	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, nil))
	w.check(w.push.SetToken(ctx, w.alice.device, w.alice.token, nil))
	w.befriend(w.bob, w.carol)
	say(w.carol)
	w.want("an older app", w.after(time.Minute), "alice comment")
	_, ops = w.start(nil)
	w.do(w.alice, ops...)
	w.want("an older app still hears the rest", w.after(time.Minute), "bob friendStarted", "carol friendStarted")

	// Updating sends the token again, with the kinds. One from the future is fine.
	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, append([]string{"someday"}, allKinds...)))
	say(w.carol)
	w.want("updated", w.after(time.Minute), "alice comment", "bob answer")
	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, nil))
	say(w.carol)
	w.want("back on the older app", w.after(time.Minute), "alice comment")

	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, []string{}))
	_, ops = w.start(nil)
	w.do(w.alice, ops...)
	w.want("an app that shows none", w.after(time.Minute), "carol friendStarted")

	// A finish that takes over a PR gives each phone the part it can show.
	x, ops = w.start(nil)
	w.do(w.alice, ops...)
	w.after(10 * time.Minute)
	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, []string{"friendFinished"}))
	w.check(w.push.SetToken(ctx, w.carol.device, w.carol.token, []string{"friendPr"}))
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)}))
	w.want("each knows one of the two", w.after(0), "bob friendFinished", "carol friendPr")

	for _, bad := range [][]string{{""}, {"a b"}, {"\x00"}, {strings.Repeat("x", 65)}, make([]string, 65)} {
		if err := w.push.SetToken(ctx, w.bob.device, w.bob.token, bad); !errors.Is(err, ErrBadKinds) {
			t.Errorf("kinds %.10q: %v", bad, err)
		}
	}
}

func TestVisibilityAndSessions(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	begin := func() workout {
		x, ops := w.start(nil)
		w.do(w.alice, ops...)
		return x
	}

	begin()
	w.check(w.sync.Unfriend(ctx, w.carol.id, w.alice.id))
	w.want("unfriended while held", w.after(2*time.Minute), "bob friendStarted")

	x := begin()
	set := uuid.New()
	w.do(w.alice, x.set(set, w.ago(0), "weight"))
	w.do(w.bob, reactionOp(w.bob, x, set, false))
	w.check(w.sync.Unfriend(ctx, w.bob.id, w.alice.id))
	w.want("no friends left", w.after(6*time.Minute))
	w.befriend(w.alice, w.bob)
	w.want("friends again", w.after(0), "alice joined")

	// Between a failed attempt and its retry counts too.
	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("503")}
	x = begin()
	w.want("first attempt fails", w.after(time.Minute))
	delete(w.sender.fail, w.bob.token)
	w.do(w.alice, op("workout", x.id, nil))
	w.want("deleted before the retry", w.after(time.Minute))

	// A phone passed to another account moves its token.
	w.check(w.push.SetToken(ctx, w.carol.device, w.bob.token, allKinds))
	begin()
	w.want("token now on a stranger's session", w.after(2*time.Minute))
	w.check(w.push.SetToken(ctx, w.bob.device, w.bob.token, allKinds))

	begin()
	w.check(w.acc.RevokeDevice(ctx, w.bob.id, w.bob.device))
	w.want("signed out while held", w.after(2*time.Minute))
	if err := w.push.SetToken(ctx, w.bob.device, w.bob.token, allKinds); !errors.Is(err, ErrDeviceGone) {
		t.Errorf("token for a revoked device: %v", err)
	}
	for _, bad := range []string{"", "a b", "é", strings.Repeat("x", 5000)} {
		if err := w.push.SetToken(ctx, w.alice.device, bad, allKinds); !errors.Is(err, ErrBadToken) {
			t.Errorf("token %.10q: %v", bad, err)
		}
	}
}

// TestPrivateWorkouts makes a workout private after its alert was queued, and
// checks that friends hear nothing.
func TestPrivateWorkouts(t *testing.T) {
	w := newWorld(t)
	begin := func(extra fields) workout {
		x, ops := w.start(extra)
		w.do(w.alice, ops...)
		return x
	}
	private := func(x workout, on bool) {
		w.t.Helper()
		// Save first, so the alert is in the queue before the workout changes.
		w.push.saveInbox()
		w.do(w.alice, op("workout", x.id, fields{"private": on}))
	}
	finish := func(x workout) { w.do(w.alice, op("workout", x.id, fields{"finishedAt": w.ago(0)})) }

	x := begin(nil)
	private(x, true)
	w.want("started", w.after(2*time.Minute))

	x = begin(nil)
	w.want("shared so far", w.after(time.Minute), "bob friendStarted", "carol friendStarted")
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	private(x, true)
	w.want("PR", w.after(6*time.Minute))

	x = begin(nil)
	w.after(time.Minute)
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	finish(x)
	private(x, true)
	w.want("finished with a PR", w.after(6*time.Minute))
	private(x, false)
	w.want("shared after the alert was dropped", w.after(10*time.Minute))

	// Between a failed attempt and its retry.
	x = begin(nil)
	w.after(time.Minute)
	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("503")}
	w.do(w.alice, x.set(uuid.New(), w.ago(0)))
	finish(x)
	w.want("bob's send fails", w.after(0), "carol friendFinished")
	clear(w.sender.fail)
	private(x, true)
	w.want("private before the retry", w.after(10*time.Minute))

	x = begin(fields{"private": true})
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.want("private from the start", w.after(6*time.Minute))
	finish(x)
	w.want("private to the end", w.after(10*time.Minute))

	// Hidden by the owner's default, by a phone that doesn't say so.
	w.do(w.alice, op("profile", w.alice.id, fields{"privateByDefault": true}))
	x = begin(nil)
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.want("private by default", w.after(6*time.Minute))
	finish(x)
	w.want("private by default to the end", w.after(10*time.Minute))
	w.do(w.alice, op("profile", w.alice.id, fields{"privateByDefault": false}))

	// A reaction goes to the owner, who still sees it.
	x = begin(nil)
	set := uuid.New()
	w.do(w.alice, x.set(set, w.ago(0)))
	w.after(time.Minute)
	w.do(w.bob, reactionOp(w.bob, x, set, false))
	private(x, true)
	w.want("reaction", w.after(time.Minute), "alice reaction")

	// A comment stays quiet: its author can no longer see the workout.
	x = begin(nil)
	w.after(time.Minute)
	w.do(w.bob, op("comment", uuid.New(), fields{"workoutId": x.id, "text": "Nice one"}))
	private(x, true)
	w.want("comment", w.after(time.Minute))
	private(x, false)
	w.want("shared after the comment's alert was dropped", w.after(time.Minute))
}

func TestRetriesAndDeadTokens(t *testing.T) {
	w := newWorld(t)
	begin := func() {
		_, ops := w.start(nil)
		w.do(w.alice, ops...)
	}
	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("503")}
	begin()
	w.want("bob's send fails", w.after(time.Minute), "carol friendStarted")
	w.want("too soon to retry", w.after(20*time.Second))
	delete(w.sender.fail, w.bob.token)
	w.want("only bob is retried", w.after(11*time.Second), "bob friendStarted")

	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("503")}
	begin()
	w.after(time.Minute)
	for range maxAttempts {
		w.after(9 * time.Minute)
	}
	delete(w.sender.fail, w.bob.token)
	w.want("gave up", w.after(10*time.Minute))

	w.sender.fail[w.bob.token] = &RetryError{Err: errors.New("429"), After: 10 * time.Minute}
	begin()
	w.after(time.Minute)
	delete(w.sender.fail, w.bob.token)
	w.want("Retry-After holds it back", w.after(9*time.Minute))
	w.want("then it goes", w.after(time.Minute), "bob friendStarted")

	w.sender.fail[w.bob.token] = &DeadTokenError{Err: errors.New("UNREGISTERED")}
	begin()
	w.want("dead token", w.after(time.Minute), "carol friendStarted")
	var n int
	w.check(w.pool.QueryRow(context.Background(), `SELECT count(*) FROM push_tokens WHERE token = $1`, w.bob.token).Scan(&n))
	if n != 0 {
		t.Error("the dead token is still there")
	}
}

// TestDatabaseReadOnly covers a database that can be read but not written. An
// alert sent then could not be recorded, and would go out again and again.
func TestDatabaseReadOnly(t *testing.T) {
	w := newWorld(t)
	_, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.push.saveInbox()
	exec := func(sql string) {
		_, err := w.pool.Exec(context.Background(), sql)
		w.check(err)
	}
	exec(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'read-only'; END $$`)
	exec(`CREATE TRIGGER refuse BEFORE UPDATE ON push_events EXECUTE FUNCTION refuse()`)
	w.want("no writes", w.after(time.Minute))
	exec(`DROP TRIGGER refuse ON push_events`)
	w.want("writes work again", w.after(time.Minute), "bob friendStarted", "carol friendStarted")
	w.want("only once", w.after(time.Minute))
}

func TestRestart(t *testing.T) {
	w := newWorld(t)
	_, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.push.saveInbox()
	w.restart()
	w.want("held across a quick restart", w.after(time.Minute), "bob friendStarted", "carol friendStarted")
	w.restart()
	w.want("not sent twice", w.after(time.Minute))

	for i := range 5 {
		x, ops := w.start(fields{"title": fmt.Sprint("Workout ", i)})
		w.do(w.alice, append(ops, x.set(uuid.New(), w.ago(0), "weight"), op("workout", x.id, fields{"finishedAt": w.ago(0)}))...)
	}
	w.push.saveInbox()
	w.restart()
	w.want("back after two hours", w.after(2*time.Hour))
}

// TestRun covers the real loop: an alert goes out without anyone polling, and
// what arrives during shutdown is saved.
func TestRun(t *testing.T) {
	w := newWorld(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { w.push.Run(ctx); close(done) }()
	x, ops := w.start(nil)
	w.do(w.alice, append(ops, x.set(uuid.New(), w.ago(0)), op("workout", x.id, fields{"finishedAt": w.ago(0)}))...)
	deadline := time.Now().Add(10 * time.Second)
	for {
		w.sender.mu.Lock()
		n := len(w.sender.sent)
		w.sender.mu.Unlock()
		if n == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("sent %d of 2", n)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	for range 20 {
		_, ops = w.start(nil)
		w.do(w.alice, ops...)
		w.push.Run(ctx) // already cancelled: saves and returns
	}
	var n int
	w.check(w.pool.QueryRow(context.Background(), `SELECT count(*) FROM push_events WHERE kind = 'friendStarted' AND done_at IS NULL`).Scan(&n))
	if n != 21 { // and the first workout's, still held
		t.Errorf("%d alerts saved at shutdown, want 21", n)
	}
}

func TestBusyWorkerDoesNotBlockSync(t *testing.T) {
	s := New(nil, slog.New(slog.DiscardHandler), Options{Sender: &fakeSender{}})
	done := make(chan struct{})
	go func() {
		for range inboxSize + 10 {
			s.RecordActivity([]syncsvc.Activity{{Kind: syncsvc.ActivityStarted}})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("RecordActivity blocked")
	}
}

type testQueryTracer struct {
	count      atomic.Int64
	minDueSeen chan struct{}
	failMinDue atomic.Bool
	minDueErrs atomic.Int64
}

func (tr *testQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.count.Add(1)
	if strings.Contains(data.SQL, "min(due_at)") {
		if tr.failMinDue.Load() {
			tr.minDueErrs.Add(1)
			cctx, cancel := context.WithCancel(ctx)
			cancel()
			return cctx
		}
	}
	return ctx
}

func (tr *testQueryTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if tr.minDueSeen != nil && data.Err == nil && strings.Contains(data.CommandTag.String(), "SELECT") {
		select {
		case tr.minDueSeen <- struct{}{}:
		default:
		}
	}
}

func openTracedTestPool(t *testing.T, tr pgx.QueryTracer) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	url := dbtest.NewDatabase(t)
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Tracer = tr
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, log); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestIdleRunAndEmptyQueue(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	minDueCh := make(chan struct{}, 16)
	tr := &testQueryTracer{}
	pool := openTracedTestPool(t, tr)

	now := time.Now().UTC().Truncate(time.Millisecond)
	sender := &fakeSender{fail: map[string]error{}}
	acc, err := accounts.New(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	svc := New(pool, slog.New(slog.DiscardHandler), Options{Sender: sender, Now: func() time.Time { return now }})
	syncSvc := syncsvc.New(pool, syncsvc.Options{Activity: svc, Now: func() time.Time { return now }})
	w := &world{t: t, pool: pool, acc: acc, sync: syncSvc, push: svc, sender: sender, now: now}
	w.alice, w.bob, w.carol = w.user("alice"), w.user("bob"), w.user("carol")
	w.befriend(w.alice, w.bob)
	w.befriend(w.alice, w.carol)

	w.want("the invites", w.after(0), "alice joined", "alice joined")

	// Empty queue: sendDue signals idle with no poll timer.
	if wait, hasWait := svc.sendDue(ctx); hasWait || wait != 0 {
		t.Fatalf("empty queue sendDue = (%s, %v), want (0, false)", wait, hasWait)
	}

	// Start Run and wait for the initial startup purge + sendDue pass to settle.
	tr.minDueSeen = minDueCh
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { svc.Run(runCtx); close(done) }()

	// Startup runs purge (DELETE), nextDue (SELECT), and min(due_at) (SELECT).
	for range 2 {
		select {
		case <-minDueCh:
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for startup sendDue")
		}
	}
	// Let Run enter select.
	time.Sleep(25 * time.Millisecond)
	idleBefore := tr.count.Load()
	time.Sleep(150 * time.Millisecond)
	if got := tr.count.Load(); got != idleBefore {
		t.Fatalf("Run executed %d DB queries while idle, want 0", got-idleBefore)
	}

	// Deliver a finished workout directly through RecordActivity and verify Run wakes up.
	x, ops := w.start(nil)
	w.do(w.alice, append(ops, x.set(uuid.New(), w.ago(0)), op("workout", x.id, fields{"finishedAt": w.ago(0)}))...)
	deadline := time.Now().Add(5 * time.Second)
	for {
		sender.mu.Lock()
		n := len(sender.sent)
		sender.mu.Unlock()
		if n == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("sent %d of 2 messages after waking from idle", n)
		}
		time.Sleep(10 * time.Millisecond)
	}

	cancel()
	<-done
}

func TestSendDueHoldDuration(t *testing.T) {
	w := newWorld(t)
	x, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.after(2 * time.Minute)

	// PR alerts are held for 5 minutes; sendDue must return the full hold, not clamp to 1m.
	w.do(w.alice, x.set(uuid.New(), w.ago(0), "weight"))
	w.push.saveInbox()
	wait, hasWait := w.push.sendDue(context.Background())
	if !hasWait {
		t.Fatal("expected hasWait=true for held PR alert")
	}
	if wait != 5*time.Minute {
		t.Fatalf("wait = %s, want 5m", wait)
	}
}

func TestSendDueMinDueErrorBacksOff(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	tr := &testQueryTracer{}
	pool := openTracedTestPool(t, tr)
	now := time.Now().UTC().Truncate(time.Millisecond)
	svc := New(pool, slog.New(slog.DiscardHandler), Options{Sender: &fakeSender{}, Now: func() time.Time { return now }})

	tr.failMinDue.Store(true)
	wait, hasWait := svc.sendDue(ctx)
	if tr.minDueErrs.Load() == 0 {
		t.Fatal("expected SELECT min(due_at) error to be injected")
	}
	if !hasWait || wait != idlePoll {
		t.Fatalf("sendDue on min(due_at) error = (%s, %v), want (%s, true)", wait, hasWait, idlePoll)
	}
}

func TestSendDueEventsPerPassImmediateContinue(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	const total = eventsPerPass + 5
	for i := range total {
		x, ops := w.start(fields{"title": fmt.Sprintf("Workout %d", i)})
		w.do(w.alice, ops...)
		_ = x
	}
	w.push.saveInbox()
	w.now = w.now.Add(2 * time.Minute)

	wait, hasWait := w.push.sendDue(ctx)
	if !hasWait || wait != 0 {
		t.Fatalf("first sendDue at eventsPerPass = (%s, %v), want (0, true)", wait, hasWait)
	}
	var remaining int
	w.check(w.pool.QueryRow(ctx, `SELECT count(*) FROM push_events WHERE done_at IS NULL`).Scan(&remaining))
	if remaining != total-eventsPerPass {
		t.Fatalf("remaining pending events = %d, want %d", remaining, total-eventsPerPass)
	}

	wait, hasWait = w.push.sendDue(ctx)
	if hasWait || wait != 0 {
		t.Fatalf("second sendDue after draining = (%s, %v), want (0, false)", wait, hasWait)
	}
	w.check(w.pool.QueryRow(ctx, `SELECT count(*) FROM push_events WHERE done_at IS NULL`).Scan(&remaining))
	if remaining != 0 {
		t.Fatalf("remaining pending events after second pass = %d, want 0", remaining)
	}
}

func TestZeroRecipientsSkipsRetryLater(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()

	// Case 1: private workout has 0 eligible devices.
	priv, ops := w.start(fields{"private": true})
	w.do(w.alice, ops...)
	w.want("private workout", w.after(2*time.Minute))

	var attempts int
	var doneAt *time.Time
	w.check(w.pool.QueryRow(ctx,
		`SELECT attempts, done_at FROM push_events WHERE workout_id = $1 AND kind = 'friendStarted'`,
		priv.id).Scan(&attempts, &doneAt))
	if attempts != 0 {
		t.Errorf("private workout attempts = %d, want 0", attempts)
	}
	if doneAt == nil {
		t.Fatal("private workout done_at is nil, want set")
	}

	// Re-sharing the private workout later must remain silent because done_at was set.
	w.do(w.alice, op("workout", priv.id, fields{"private": false}))
	w.want("re-shared private workout", w.after(10*time.Minute))

	// Case 2: all friends muted the category.
	w.check(w.push.SetCategories(ctx, w.bob.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityStarted: false}))
	w.check(w.push.SetCategories(ctx, w.carol.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityStarted: false}))
	muted, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.want("all-muted workout", w.after(2*time.Minute))

	doneAt = nil
	w.check(w.pool.QueryRow(ctx,
		`SELECT attempts, done_at FROM push_events WHERE workout_id = $1 AND kind = 'friendStarted'`,
		muted.id).Scan(&attempts, &doneAt))
	if attempts != 0 {
		t.Errorf("all-muted workout attempts = %d, want 0", attempts)
	}
	if doneAt == nil {
		t.Fatal("all-muted workout done_at is nil, want set")
	}

	// Unmuting does not retroactively alert for the finished event.
	w.check(w.push.SetCategories(ctx, w.bob.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityStarted: true}))
	w.check(w.push.SetCategories(ctx, w.carol.id, map[syncsvc.ActivityKind]bool{syncsvc.ActivityStarted: true}))
	w.want("after unmuting", w.after(10*time.Minute))

	// Sanity check: an event with recipients still increments attempts before sending.
	pub, ops := w.start(nil)
	w.do(w.alice, ops...)
	w.want("public workout", w.after(2*time.Minute), "bob friendStarted", "carol friendStarted")
	doneAt = nil
	w.check(w.pool.QueryRow(ctx,
		`SELECT attempts, done_at FROM push_events WHERE workout_id = $1 AND kind = 'friendStarted'`,
		pub.id).Scan(&attempts, &doneAt))
	if attempts != 1 {
		t.Errorf("public workout attempts = %d, want 1", attempts)
	}
	if doneAt == nil {
		t.Fatal("public workout done_at is nil, want set")
	}
}
