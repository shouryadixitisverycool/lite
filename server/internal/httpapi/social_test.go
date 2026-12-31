package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

// person is a user with one phone. The phone applies pull pages by the rules
// in docs/sync/push-pull.md and docs/sync/social.md, so tests can check what
// is left on it and not just what one response said.
type person struct {
	e     *syncEnv
	id    uuid.UUID
	tok   string
	proto string

	cursor    string
	since     map[string]any            // friendsSince by user ID
	workouts  map[string]map[string]any // last copy by ID
	exercises map[string]map[string]any
	reactions map[string]map[string]any // top-level list, versions 1 and 2
	people    map[string]string
	raw       strings.Builder // every response body
	resets    int
}

func newPerson(e *syncEnv, name string) *person {
	id, _, tok := e.registerUser(name)
	return &person{
		e: e, id: id, tok: tok, proto: "3",
		since: map[string]any{}, workouts: map[string]map[string]any{}, exercises: map[string]map[string]any{},
		reactions: map[string]map[string]any{}, people: map[string]string{},
	}
}

func (p *person) call(method, path string, body any) resp {
	p.e.t.Helper()
	p.e.proto = p.proto
	return p.e.call(method, path, p.tok, body)
}

func op(entity, id string, fields map[string]any) map[string]any {
	return map[string]any{"opId": newUUID(), "entity": entity, "id": id, "kind": "upsert", "fields": fields}
}

func del(entity, id string) map[string]any {
	return map[string]any{"opId": newUUID(), "entity": entity, "id": id, "kind": "delete"}
}

// try pushes ops and returns "applied", "duplicate" or the rejection code of each.
func (p *person) try(ops ...map[string]any) []string {
	p.e.t.Helper()
	r := p.call("POST", "/v1/sync/push", map[string]any{"ops": ops})
	wantStatus(p.e.t, r, http.StatusOK, "")
	var out []string
	for _, res := range r.body["results"].([]any) {
		m := res.(map[string]any)
		if m["status"] == "rejected" {
			out = append(out, m["code"].(string))
		} else {
			out = append(out, m["status"].(string))
		}
	}
	return out
}

func (p *person) push(ops ...map[string]any) {
	p.e.t.Helper()
	for i, got := range p.try(ops...) {
		if got != "applied" {
			p.e.t.Fatalf("op %d = %s, want applied: %v", i, got, ops[i])
		}
	}
}

func (p *person) page(limit int) (more bool) {
	p.e.t.Helper()
	p.e.proto = p.proto
	r := p.e.pull(p.tok, p.cursor, limit)
	wantStatus(p.e.t, r, http.StatusOK, "")
	p.raw.WriteString(r.raw)
	if r.body["reset"] == true {
		p.resets++
		clear(p.workouts)
		clear(p.exercises)
		clear(p.reactions)
	}
	since := map[string]any{}
	for _, raw := range r.body["owners"].([]any) {
		o := raw.(map[string]any)
		since[o["userId"].(string)] = o["friendsSince"]
	}
	gone := func(owner any) bool {
		now, ok := since[owner.(string)]
		if !ok {
			return true
		}
		before, had := p.since[owner.(string)]
		return p.proto >= "3" && had && before != now
	}
	for _, rows := range []map[string]map[string]any{p.workouts, p.exercises, p.reactions} {
		maps.DeleteFunc(rows, func(_ string, row map[string]any) bool { return gone(row["ownerId"]) })
	}
	p.since = since
	for _, raw := range r.body["deleted"].([]any) {
		delete(p.workouts, raw.(map[string]any)["id"].(string))
	}
	store := func(list string, into map[string]map[string]any) {
		for _, raw := range r.body[list].([]any) {
			row := raw.(map[string]any)
			into[row["id"].(string)] = row
		}
	}
	store("workouts", p.workouts)
	store("customExercises", p.exercises)
	store("reactions", p.reactions)
	// The client rejects a page without the list, even when nothing changed.
	list, ok := r.body["people"].([]any)
	if ok != (p.proto >= "3") {
		p.e.t.Fatalf("protocol %s page has people = %t: %s", p.proto, ok, r.raw)
	}
	if ok {
		for _, raw := range list {
			m := raw.(map[string]any)
			if len(m) != 2 {
				p.e.t.Fatalf("a person carries more than an ID and a name: %v", m)
			}
			p.people[m["userId"].(string)] = m["displayName"].(string)
		}
	}
	p.cursor = r.str("cursor")
	return r.body["hasMore"] == true
}

func (p *person) sync() {
	p.e.t.Helper()
	for range 50 {
		if !p.page(0) {
			p.page(0) // nothing changed since, so this takes the fast path
			return
		}
	}
	p.e.t.Fatal("pull never finished")
}

func (p *person) unfriend(o *person) {
	p.e.t.Helper()
	wantStatus(p.e.t, p.call("DELETE", "/v1/friends/"+o.id.String(), nil), http.StatusNoContent, "")
}

// texts returns the comments on a workout as this phone has them.
func (p *person) texts(workout string) []string {
	out := []string{}
	if w, ok := p.workouts[workout]; ok {
		for _, raw := range w["comments"].([]any) {
			out = append(out, raw.(map[string]any)["text"].(string))
		}
	}
	return out
}

// claps returns "author emoji" per nested reaction, sorted.
func (p *person) claps(workout string) []string {
	out := []string{}
	if w, ok := p.workouts[workout]; ok {
		for _, raw := range w["reactions"].([]any) {
			m := raw.(map[string]any)
			out = append(out, fmt.Sprintf("%s %s set=%t", m["ownerId"], m["emoji"], m["setId"] != nil))
		}
	}
	slices.Sort(out)
	return out
}

// session is a finished workout with one done set of one exercise.
type session struct{ id, entry, set, exercise string }

func newSession() session { return session{newUUID(), newUUID(), newUUID(), newUUID()} }

func (s session) ops(title string, private any) []map[string]any {
	fields := map[string]any{"title": title, "startedAt": "2026-12-15T09:00:00.000Z", "finishedAt": "2026-12-15T10:00:00.000Z"}
	if private != nil {
		fields["private"] = private
	}
	return []map[string]any{
		op("workout", s.id, fields),
		op("exerciseEntry", s.entry, map[string]any{"workoutId": s.id, "exerciseId": s.exercise, "position": 0}),
		op("set", s.set, map[string]any{"workoutId": s.id, "entryId": s.entry, "position": 0, "reps": 5, "weightG": 100000, "completedAt": "2026-12-15T09:10:00.000Z"}),
	}
}

func setPrivate(workout string, v bool) map[string]any {
	return op("workout", workout, map[string]any{"private": v})
}

func (p *person) clap(workout string, fields map[string]any) map[string]any {
	f := map[string]any{"workoutId": workout}
	maps.Copy(f, fields)
	return op("reaction", syncsvc.WorkoutReactionID(p.id, uuid.MustParse(workout)).String(), f)
}

func (p *person) clapSet(s session, fields map[string]any) map[string]any {
	f := map[string]any{"workoutId": s.id, "setId": s.set}
	maps.Copy(f, fields)
	return op("reaction", syncsvc.SetReactionID(p.id, uuid.MustParse(s.set)).String(), f)
}

// unclap and unclapSet send what the app sends to take a reaction back.
func (p *person) unclap(workout string) map[string]any {
	return op("reaction", syncsvc.WorkoutReactionID(p.id, uuid.MustParse(workout)).String(), map[string]any{"removed": true})
}

func (p *person) unclapSet(s session) map[string]any {
	return op("reaction", syncsvc.SetReactionID(p.id, uuid.MustParse(s.set)).String(), map[string]any{"removed": true})
}

func say(workout, text string) (string, map[string]any) {
	id := newUUID()
	return id, op("comment", id, map[string]any{"workoutId": workout, "text": text})
}

func equal[T comparable](t *testing.T, what string, got, want []T) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("%s = %v, want %v", what, got, want)
	}
}

// gang is the cast of docs/sync/social.md. Ana and Cal are Ben's friends and
// not each other's. Dee is Ana's friend only.
func gang(t *testing.T) (e *syncEnv, ben, ana, cal, dee *person) {
	t.Helper()
	e = newSyncEnv(t)
	ben, ana, cal, dee = newPerson(e, "ben"), newPerson(e, "ana"), newPerson(e, "cal"), newPerson(e, "dee")
	e.befriend(ben.tok, ana.tok)
	e.befriend(ben.tok, cal.tok)
	e.befriend(ana.tok, dee.tok)
	return e, ben, ana, cal, dee
}

func TestGroupSeesReactionsAndComments(t *testing.T) {
	e, ben, ana, cal, dee := gang(t)
	s := newSession()
	ben.push(s.ops("Push", nil)...)
	for _, p := range []*person{ben, ana, cal, dee} {
		p.sync()
	}
	deeCursor := dee.cursor
	e.rec.take()

	c1, comment := say(s.id, "Strong.")
	ana.push(ana.clap(s.id, map[string]any{"emoji": "🔥"}), ana.clapSet(s, nil), comment)
	if got, want := e.rec.take(), map[uuid.UUID]bool{ana.id: false, ben.id: true}; !maps.Equal(got, want) {
		t.Fatalf("nudges = %v, want %v", got, want)
	}

	for name, p := range map[string]*person{"ben": ben, "ana": ana, "cal": cal} {
		p.sync()
		equal(t, name+" comments", p.texts(s.id), []string{"Strong."})
		equal(t, name+" reactions", p.claps(s.id), []string{ana.id.String() + " 👏 set=true", ana.id.String() + " 🔥 set=false"})
		if p.people[ana.id.String()] != "ana" {
			t.Fatalf("%s has no name for ana: %v", name, p.people)
		}
	}
	dee.sync()
	if dee.cursor != deeCursor || strings.Contains(dee.raw.String(), s.id) || strings.Contains(dee.raw.String(), c1) {
		t.Fatal("dee, who isn't ben's friend, learned about the reaction")
	}
	// Cal learns Ana's name and nothing else about Ana.
	if _, isOwner := cal.since[ana.id.String()]; isOwner {
		t.Fatal("ana is in cal's owners")
	}

	// Another emoji, and a second tap from another device, keep one row.
	ana.push(ana.clap(s.id, map[string]any{"emoji": "💪"}))
	cal.sync()
	equal(t, "changed emoji", cal.claps(s.id), []string{ana.id.String() + " 👏 set=true", ana.id.String() + " 💪 set=false"})
	ana.push(ana.unclap(s.id))
	cal.sync()
	equal(t, "removed reaction", cal.claps(s.id), []string{ana.id.String() + " 👏 set=true"})
	// Removing and adding back without an emoji keeps the last one.
	ana.push(ana.clap(s.id, map[string]any{"removed": false}))
	cal.sync()
	equal(t, "restored reaction", cal.claps(s.id), []string{ana.id.String() + " 👏 set=true", ana.id.String() + " 💪 set=false"})

	// Ana unfriending Dee changes nothing about Ben's workout.
	ana.unfriend(dee)
	cal.sync()
	equal(t, "comments after an unrelated unfriend", cal.texts(s.id), []string{"Strong."})

	// A reaction doesn't touch updatedAt, or an old open workout would look live.
	before := cal.workouts[s.id]["updatedAt"]
	e.now.Add(int64(1e9))
	cal.push(cal.clap(s.id, nil))
	cal.sync()
	if cal.workouts[s.id]["updatedAt"] != before {
		t.Fatal("a reaction moved the workout's updatedAt")
	}
}

func TestReactionAndCommentValidation(t *testing.T) {
	_, ben, ana, cal, dee := gang(t)
	s, hidden := newSession(), newSession()
	ben.push(s.ops("Push", nil)...)
	ben.push(hidden.ops("Quiet", true)...)
	gone := newSession()
	ben.push(gone.ops("Oops", nil)...)
	ben.push(del("workout", gone.id))

	// Workouts Ana can't see all look the same, whatever the reason.
	missing := newUUID()
	for name, id := range map[string]string{"private": hidden.id, "deleted": gone.id, "missing": missing} {
		_, c := say(id, "hi")
		r := ana.call("POST", "/v1/sync/push", map[string]any{"ops": []any{ana.clap(id, nil), c}})
		for _, raw := range r.body["results"].([]any) {
			m := raw.(map[string]any)
			if m["code"] != "forbidden" || m["message"] != "workout is not available" || m["current"] != nil {
				t.Fatalf("%s workout answers %v", name, m)
			}
		}
	}
	_, deeComment := say(s.id, "hi")
	equal(t, "non-friend", dee.try(dee.clap(s.id, nil), dee.clapSet(s, nil), deeComment), []string{"forbidden", "forbidden", "forbidden"})

	// Bad values.
	_, blank := say(s.id, " \n\t ")
	_, empty := say(s.id, "")
	_, long := say(s.id, strings.Repeat("é", 501))
	_, max := say(s.id, strings.Repeat("é", 500))
	wrongID := op("reaction", newUUID(), map[string]any{"workoutId": s.id})
	wrongSetID := op("reaction", newUUID(), map[string]any{"workoutId": s.id, "setId": s.set})
	equal(t, "bad values", ana.try(
		blank, empty, long, max,
		ana.clap(s.id, map[string]any{"emoji": "nice"}), ana.clap(s.id, map[string]any{"emoji": "🍕"}), ana.clap(s.id, map[string]any{"emoji": nil}),
		wrongID, wrongSetID,
		ana.clap(s.id, map[string]any{"setId": nil}),
	), []string{"invalid", "invalid", "invalid", "applied", "invalid", "invalid", "invalid", "invalid", "invalid", "applied"})
	equal(t, "own workout", ben.try(ben.clap(s.id, nil), ben.clapSet(s, nil)), []string{"invalid", "invalid"})

	// Ben may comment on their own workout, but not on a private one.
	_, own := say(s.id, "thanks")
	_, ownHidden := say(hidden.id, "note to self")
	equal(t, "own comments", ben.try(own, ownHidden), []string{"applied", "forbidden"})

	// Comments can't be edited, and only the author or the workout's owner may
	// delete one. Deleting blanks the text.
	id, c := say(s.id, "typo")
	ana.push(c)
	equal(t, "edits", ana.try(op("comment", id, map[string]any{"text": "fixed"}), op("comment", id, map[string]any{"text": "typo"})), []string{"invalid", "applied"})
	equal(t, "delete by someone else", cal.try(del("comment", id)), []string{"forbidden"})
	equal(t, "patch by someone else", cal.try(op("comment", id, map[string]any{"text": "typo"})), []string{"forbidden"})
	ben.push(del("comment", id))
	var text string
	if err := ben.e.pool.QueryRow(context.Background(), `SELECT text FROM comments WHERE id = $1`, id).Scan(&text); err != nil || text != "" {
		t.Fatalf("deleted comment still holds %q (%v)", text, err)
	}
	equal(t, "deleted comment stays deleted", ana.try(op("comment", id, map[string]any{"workoutId": s.id, "text": "typo"})), []string{"deleted"})
	equal(t, "private must be a boolean", ben.try(op("workout", s.id, map[string]any{"private": nil}), op("workout", s.id, map[string]any{"private": "yes"})), []string{"invalid", "invalid"})

	// The cap counts deleted comments and comes back per person.
	var ops []map[string]any
	for i := range syncsvc.MaxCommentsPerWorkout + 1 {
		_, c := say(s.id, fmt.Sprint(i))
		ops = append(ops, c)
	}
	got := cal.try(ops...)
	if got[len(got)-2] != "applied" || got[len(got)-1] != "invalid" {
		t.Fatalf("comment cap: %v", got[len(got)-2:])
	}
	_, c = say(s.id, "still room")
	ana.push(c)
}

func TestPrivateFromTheStartLeavesNoTrace(t *testing.T) {
	e, ben, _, cal, _ := gang(t)
	shown := newSession()
	ben.push(shown.ops("Shown", nil)...)
	cal.sync()
	cursor := cal.cursor
	e.rec.take()

	quiet := func(what string) {
		t.Helper()
		if toFriends := e.rec.take()[ben.id]; toFriends {
			t.Fatalf("%s: friends were nudged", what)
		}
		cal.sync()
		if cal.cursor != cursor {
			t.Fatalf("%s: friends' counter moved", what)
		}
	}
	secret := newSession()
	ben.push(op("customExercise", secret.exercise, map[string]any{"name": "Knee rehab", "kind": "repsOnly"}))
	quiet("custom exercise")
	ops := secret.ops("Secret", true)
	delete(ops[0]["fields"].(map[string]any), "finishedAt")
	ben.push(ops...)
	quiet("live private workout")
	ben.push(op("workout", secret.id, map[string]any{"finishedAt": "2026-12-15T10:00:00.000Z"}))
	quiet("finish")
	ben.push(op("customExercise", secret.exercise, map[string]any{"name": "Knee rehab, slow"}))
	quiet("exercise edit")

	// Shown and hidden again inside one push was never shown to anyone.
	ben.push(setPrivate(secret.id, false), setPrivate(secret.id, true))
	quiet("flip inside one push")
	flip := newSession()
	ben.push(append(flip.ops("Flip", nil), setPrivate(flip.id, true))...)
	quiet("created visible and hidden in one push")

	ben.push(del("workout", secret.id), del("workout", flip.id))
	quiet("delete")

	// A rejected name change is no news either. Fields are checked in random
	// order, so try a few times.
	for range 20 {
		got := ben.try(
			op("profile", ben.id.String(), map[string]any{"displayName": "Benny", "weightUnit": "stone"}),
			op("routineFolder", newUUID(), map[string]any{"name": "Hidden", "position": 0}))
		equal(t, "bad profile and a folder", got, []string{"invalid", "applied"})
		quiet("rejected name change")
	}

	// The next visible change moves the counter by exactly one, so it doesn't
	// say how much happened in between.
	ben.push(op("workout", shown.id, map[string]any{"title": "Shown 2"}))
	cal.sync()
	if before, after := cursorOf(t, cursor, ben.id), cursorOf(t, cal.cursor, ben.id); after != before+1 {
		t.Fatalf("friends' counter went from %d to %d", before, after)
	}

	fresh := newPerson(e, "eve")
	e.befriend(ben.tok, fresh.tok)
	fresh.sync()
	for name, p := range map[string]*person{"cal": cal, "eve": fresh} {
		for _, s := range []string{secret.id, secret.exercise, flip.id, "Secret", "Knee"} {
			if strings.Contains(p.raw.String(), s) {
				t.Fatalf("%s received %q", name, s)
			}
		}
	}
	ben.sync()
	if _, ok := ben.workouts[shown.id]; !ok || len(ben.workouts) != 1 {
		t.Fatalf("ben's own workouts = %v", ben.workouts)
	}
}

func cursorOf(t *testing.T, cursor string, owner uuid.UUID) int64 {
	t.Helper()
	b, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		O map[string]int64 `json:"o"`
	}
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	return c.O[owner.String()]
}

func TestTogglingPrivate(t *testing.T) {
	for _, proto := range []string{"1", "2", "3"} {
		t.Run("friend on version "+proto, func(t *testing.T) {
			e, ben, ana, cal, _ := gang(t)
			cal.proto = proto
			s := newSession()
			ben.push(op("customExercise", s.exercise, map[string]any{"name": "Sled", "kind": "weightReps"}))
			ben.push(s.ops("Push", nil)...)
			id, c := say(s.id, "nice")
			ana.push(ana.clap(s.id, nil), c)
			cal.sync()
			if _, ok := cal.workouts[s.id]; !ok {
				t.Fatal("cal doesn't have the workout")
			}
			if cal.exercises[s.exercise] == nil {
				t.Fatal("cal doesn't have the custom exercise")
			}

			e.rec.take()
			ben.push(setPrivate(s.id, true))
			if !e.rec.take()[ben.id] {
				t.Fatal("hiding a shared workout must nudge friends")
			}
			cal.sync()
			if _, ok := cal.workouts[s.id]; ok {
				t.Fatal("hidden workout is still on cal's phone")
			}
			ben.sync()
			if ben.workouts[s.id]["private"] != true {
				t.Fatalf("owner's copy: private = %v", ben.workouts[s.id]["private"])
			}
			equal(t, "owner's comments while hidden", ben.texts(s.id), []string{"nice"})

			// While hidden: edits are silent, and Ana can still take things back.
			cursor := cal.cursor
			e.rec.take()
			ben.push(op("set", s.set, map[string]any{"reps": 6}))
			ana.push(ana.unclap(s.id), del("comment", id))
			if e.rec.take()[ben.id] {
				t.Fatal("a change to a hidden workout nudged friends")
			}
			cal.sync()
			if cal.cursor != cursor {
				t.Fatal("a change to a hidden workout moved friends' counter")
			}
			// Someone who becomes Ben's friend now never hears about it.
			eve := newPerson(e, "eve")
			e.befriend(ben.tok, eve.tok)
			eve.sync()
			if strings.Contains(eve.raw.String(), s.id) || strings.Contains(eve.raw.String(), "Sled") {
				t.Fatal("a new friend heard about a hidden workout")
			}

			ben.push(setPrivate(s.id, false))
			for _, p := range []*person{cal, eve} {
				p.sync()
				w, ok := p.workouts[s.id]
				if !ok {
					t.Fatal("workout didn't come back")
				}
				if reps := w["entries"].([]any)[0].(map[string]any)["sets"].([]any)[0].(map[string]any)["reps"]; reps != float64(6) {
					t.Fatalf("reps = %v", reps)
				}
				if p.exercises[s.exercise] == nil {
					t.Fatal("custom exercise didn't come with the workout")
				}
				if p.proto >= "3" {
					equal(t, "comments", p.texts(s.id), []string{})
					equal(t, "reactions", p.claps(s.id), []string{})
					if w["private"] != false {
						t.Fatalf("friend's copy: private = %v", w["private"])
					}
				} else if _, has := w["private"]; has || w["comments"] != nil || w["reactions"] != nil {
					t.Fatalf("version %s got new keys: %v", p.proto, w)
				}
			}
		})
	}
}

func TestUnfriendRemovesWhatWasWritten(t *testing.T) {
	e, ben, ana, cal, _ := gang(t)
	s, hidden, mine := newSession(), newSession(), newSession()
	ben.push(s.ops("Push", nil)...)
	ben.push(hidden.ops("Later hidden", nil)...)
	ana.push(mine.ops("Ana's", nil)...)
	_, c1 := say(s.id, "from ana")
	_, c2 := say(hidden.id, "from ana")
	_, c3 := say(s.id, "from cal")
	_, c4 := say(mine.id, "from ben")
	ana.push(ana.clap(s.id, nil), ana.clapSet(s, nil), c1, c2)
	cal.push(cal.clap(s.id, nil), c3)
	ben.push(c4, ben.clap(mine.id, nil))
	ben.push(setPrivate(hidden.id, true))
	for _, p := range []*person{ben, ana, cal} {
		p.sync()
	}
	e.rec.take()

	ana.unfriend(ben)
	if got := e.rec.take(); !got[ben.id] || !got[ana.id] {
		t.Fatalf("remaining friends weren't nudged: %v", got)
	}
	for _, p := range []*person{ben, ana, cal} {
		p.sync()
	}
	if len(ana.workouts) != 1 || ana.workouts[mine.id] == nil {
		t.Fatalf("ana still has ben's workouts: %v", ana.workouts)
	}
	equal(t, "ana's own workout", ana.texts(mine.id), []string{})
	for name, p := range map[string]*person{"ben": ben, "cal": cal} {
		equal(t, name+" comments", p.texts(s.id), []string{"from cal"})
		equal(t, name+" reactions", p.claps(s.id), []string{cal.id.String() + " 👏 set=false"})
	}
	equal(t, "hidden workout", ben.texts(hidden.id), []string{})

	// Ana can't reach Ben's workout any more, not even to undo.
	equal(t, "ex-friend", ana.try(ana.clap(s.id, nil)), []string{"forbidden"})

	// Friends again: Ana gets the visible workouts back, without the old rows.
	e.befriend(ben.tok, ana.tok)
	ana.sync()
	equal(t, "after becoming friends again", ana.texts(s.id), []string{"from cal"})
	if _, ok := ana.workouts[hidden.id]; ok || ana.resets != 0 {
		t.Fatalf("hidden workout present: %v, resets %d", ok, ana.resets)
	}
}

// TestUnfriendAndRefriendWhileOffline covers phones that miss the whole thing.
func TestUnfriendAndRefriendWhileOffline(t *testing.T) {
	setup := func(t *testing.T, proto string) (e *syncEnv, ben, ana *person, kept, hidden session) {
		e = newSyncEnv(t)
		ben, ana = newPerson(e, "ben"), newPerson(e, "ana")
		ana.proto = proto
		e.befriend(ben.tok, ana.tok)
		kept, hidden = newSession(), newSession()
		ben.push(hidden.ops("Will be hidden", nil)...)
		ben.push(kept.ops("Stays", nil)...)
		return e, ben, ana, kept, hidden
	}
	check := func(t *testing.T, ana *person, kept, hidden session) {
		t.Helper()
		ana.sync()
		if ana.workouts[kept.id] == nil {
			t.Fatal("a workout went missing")
		}
		if ana.workouts[hidden.id] != nil {
			t.Fatal("a hidden workout is stuck on the phone")
		}
		cursor, resets := ana.cursor, ana.resets
		ana.sync()
		if ana.cursor != cursor || ana.resets != resets {
			t.Fatal("the phone didn't settle")
		}
	}
	for _, proto := range []string{"1", "3"} {
		t.Run("version "+proto+" with changes in between", func(t *testing.T) {
			e, ben, ana, kept, hidden := setup(t, proto)
			ana.sync()
			ben.unfriend(ana)
			ben.push(setPrivate(hidden.id, true))
			e.befriend(ben.tok, ana.tok)
			check(t, ana, kept, hidden)
		})
		t.Run("version "+proto+" with nothing in between", func(t *testing.T) {
			// Neither counter that friends see moves, so only the friendship's
			// start time tells the two friendships apart.
			e, ben, ana, kept, _ := setup(t, proto)
			ana.sync()
			ben.unfriend(ana)
			e.befriend(ben.tok, ana.tok)
			check(t, ana, kept, session{})
			if len(ana.workouts) != 2 {
				t.Fatalf("ana has %d workouts, want 2", len(ana.workouts))
			}
		})
		t.Run("version "+proto+" in the middle of a first pull", func(t *testing.T) {
			e, ben, ana, kept, hidden := setup(t, proto)
			for range 25 {
				ben.push(newSession().ops("Filler", nil)...)
			}
			for ana.workouts[hidden.id] == nil {
				if !ana.page(1) {
					t.Fatal("want pages left after the one with the workout")
				}
			}
			ben.unfriend(ana)
			ben.push(setPrivate(hidden.id, true))
			e.befriend(ben.tok, ana.tok)
			check(t, ana, kept, hidden)
		})
	}
	t.Run("app updated in between", func(t *testing.T) {
		e, ben, ana, kept, hidden := setup(t, "3")
		ana.sync()
		ben.unfriend(ana)
		ben.push(setPrivate(hidden.id, true))
		e.befriend(ben.tok, ana.tok)
		ana.cursor = "" // what the client does when its protocol version changes
		check(t, ana, kept, hidden)
	})
}

func TestCustomExerciseReachesFriendsOnlyThroughVisibleWorkouts(t *testing.T) {
	e, ben, ana, cal, _ := gang(t)
	s := newSession()
	ben.push(op("customExercise", s.exercise, map[string]any{"name": "Belt squat", "kind": "weightReps"}))
	ops := s.ops("Legs", nil)
	delete(ops[2]["fields"].(map[string]any), "completedAt")
	ben.push(ops...)
	cal.sync()
	if len(cal.exercises) != 0 {
		t.Fatal("an exercise with only planned sets was shared")
	}
	ben.push(op("set", s.set, map[string]any{"completedAt": "2026-12-15T09:10:00.000Z"}))
	cal.sync()
	if cal.exercises[s.exercise]["name"] != "Belt squat" {
		t.Fatalf("exercises = %v", cal.exercises)
	}
	// An edit reaches phones that already have the workout.
	e.rec.take()
	ben.push(op("customExercise", s.exercise, map[string]any{"name": "Belt squat, wide"}))
	if !e.rec.take()[ben.id] {
		t.Fatal("an edit to a shared exercise must nudge friends")
	}
	cal.sync()
	if cal.exercises[s.exercise]["name"] != "Belt squat, wide" {
		t.Fatalf("edit didn't arrive: %v", cal.exercises)
	}
	// Ana logging Ben's exercise doesn't make the server send Ben's to Dee,
	// or to Cal as Ana's.
	theft := newSession()
	theft.exercise = s.exercise
	ana.push(theft.ops("Copied", nil)...)
	eve := newPerson(e, "eve")
	e.befriend(ana.tok, eve.tok)
	eve.sync()
	if eve.workouts[theft.id] == nil || len(eve.exercises) != 0 {
		t.Fatalf("eve got someone else's exercise: %v", eve.exercises)
	}
	// Once hidden, edits stop and new friends never get it.
	ben.push(setPrivate(s.id, true))
	cal.sync()
	cursor := cal.cursor
	ben.push(op("customExercise", s.exercise, map[string]any{"name": "Post-surgery rehab"}))
	cal.sync()
	if cal.cursor != cursor || strings.Contains(cal.raw.String(), "rehab") {
		t.Fatal("an edit to an exercise that's no longer shared reached a friend")
	}
}

func TestCustomExerciseCreatedAfterItsWorkout(t *testing.T) {
	e, ben, _, cal, _ := gang(t)
	shown, hidden := newSession(), newSession()
	ben.push(shown.ops("Legs", nil)...)
	ben.push(hidden.ops("Rehab", true)...)
	cal.sync()
	cursor := cal.cursor

	e.rec.take()
	ben.push(op("customExercise", hidden.exercise, map[string]any{"name": "Post-surgery rehab", "kind": "weightReps"}))
	if e.rec.take()[ben.id] {
		t.Fatal("an exercise only a private workout uses nudged friends")
	}
	cal.sync()
	if cal.cursor != cursor || len(cal.exercises) != 0 {
		t.Fatalf("an exercise only a private workout uses reached a friend: %v", cal.exercises)
	}

	ben.push(op("customExercise", shown.exercise, map[string]any{"name": "Belt squat", "kind": "weightReps"}))
	if !e.rec.take()[ben.id] {
		t.Fatal("the definition of a shared exercise must nudge friends")
	}
	cal.sync()
	if len(cal.exercises) != 1 || cal.exercises[shown.exercise]["name"] != "Belt squat" {
		t.Fatalf("exercises = %v", cal.exercises)
	}
}

func TestOldClientsKeepSetReactions(t *testing.T) {
	_, ben, ana, cal, _ := gang(t)
	ben.proto, ana.proto = "2", "2"
	s := newSession()
	ben.push(s.ops("Push", nil)...)
	ben.sync()
	ana.sync()

	cal.push(cal.clap(s.id, nil), cal.clapSet(s, map[string]any{"emoji": "🔥"}))
	ana.push(ana.clapSet(s, nil))
	ben.sync()
	ana.sync()
	setReaction := syncsvc.SetReactionID(cal.id, uuid.MustParse(s.set)).String()
	anas := syncsvc.SetReactionID(ana.id, uuid.MustParse(s.set)).String()
	if len(ben.reactions) != 2 || ben.reactions[setReaction]["removed"] != false || ben.reactions[setReaction]["setId"] != s.set {
		t.Fatalf("owner on version 2 has %v", ben.reactions)
	}
	if len(ana.reactions) != 1 || ana.reactions[anas] == nil {
		t.Fatalf("reactor on version 2 has %v, want only their own", ana.reactions)
	}
	cal.push(cal.unclapSet(s))
	ben.sync()
	if ben.reactions[setReaction]["removed"] != true {
		t.Fatal("a removed reaction didn't reach the owner on version 2")
	}
	// Taking a reaction back works after the set is unticked, so it doesn't
	// return when the set is done again.
	ben.push(op("set", s.set, map[string]any{"completedAt": nil}))
	ana.push(ana.unclapSet(s))
	equal(t, "new reaction on an unticked set", cal.try(cal.clapSet(s, map[string]any{"removed": false})), []string{"invalid"})
	ben.push(op("set", s.set, map[string]any{"completedAt": "2026-12-15T09:10:00.000Z"}))
	cal.sync()
	// Unfriending must not hand the owner's old app the ex-friend's rows.
	ben.unfriend(cal)
	ben.sync()
	if len(ben.reactions) != 1 || ben.reactions[anas] == nil {
		t.Fatalf("after unfriending, owner on version 2 has %v", ben.reactions)
	}
	ben.e.befriend(ben.tok, cal.tok)
	cal.push(cal.clap(s.id, map[string]any{"removed": false}))
	cal.sync()
	equal(t, "reactions after ticking again", cal.claps(s.id), []string{cal.id.String() + " 👏 set=false"})
}

// TestReactionsRacePrivacy has friends react while the owner flips a workout.
// Whatever the order, a hidden workout must end up hidden and nothing may
// deadlock.
func TestReactionsRacePrivacy(t *testing.T) {
	_, ben, ana, cal, _ := gang(t)
	theirs := newSession()
	s := newSession()
	ben.push(s.ops("Push", nil)...)
	ana.push(theirs.ops("Ana's", nil)...)
	ben.e.proto = "3" // shared by all calls below, so set it once
	raw := func(p *person, ops ...map[string]any) int {
		return p.e.push(p.tok, ops).code
	}
	var wg sync.WaitGroup
	codes := make(chan int, 200)
	for i := range 20 {
		wg.Go(func() { codes <- raw(ben, setPrivate(s.id, i%2 == 0)) })
		wg.Go(func() { codes <- raw(ana, ana.clap(s.id, map[string]any{"removed": i%2 == 0})) })
		wg.Go(func() { _, c := say(s.id, "x"); codes <- raw(cal, c) })
		wg.Go(func() { codes <- raw(ben, ben.clap(theirs.id, nil)) })
	}
	wg.Wait()
	close(codes)
	for c := range codes {
		if c != http.StatusOK {
			t.Fatalf("push answered %d", c)
		}
	}
	ben.push(setPrivate(s.id, true))
	cal.sync()
	if _, ok := cal.workouts[s.id]; ok {
		t.Fatal("cal still has a hidden workout")
	}
	ben.push(setPrivate(s.id, false))
	cal.sync()
	ben.sync()
	equal(t, "comments", cal.texts(s.id), ben.texts(s.id))
	equal(t, "reactions", cal.claps(s.id), ben.claps(s.id))
}

func TestUnfriendAcrossManyWorkouts(t *testing.T) {
	_, ben, ana, cal, _ := gang(t)
	var sessions []session
	for range 45 {
		s := newSession()
		sessions = append(sessions, s)
		ben.push(s.ops("Push", nil)...)
	}
	for _, s := range sessions {
		ana.push(ana.clap(s.id, nil))
	}
	cal.sync()
	ana.unfriend(ben)
	// No page may hold everything at once.
	pages := 1
	for cal.page(1) {
		pages++
	}
	if pages < 3 {
		t.Fatalf("45 workouts came in %d pages", pages)
	}
	for _, s := range sessions {
		equal(t, "reactions", cal.claps(s.id), []string{})
	}
}

func TestRegisteringWithAnInviteHidesOldTombstones(t *testing.T) {
	e := newSyncEnv(t)
	ben := newPerson(e, "ben")
	gone, hidden, shown := newSession(), newSession(), newSession()
	ben.push(gone.ops("Gone", nil)...)
	ben.push(hidden.ops("Hidden", nil)...)
	ben.push(shown.ops("Shown", nil)...)
	ben.push(del("workout", gone.id), setPrivate(hidden.id, true))
	inv := ben.call("POST", "/v1/server-invites", nil)
	wantStatus(t, inv, http.StatusCreated, "")
	r := e.register(inv.str("code"), "ana", "correct horse battery")
	wantStatus(t, r, http.StatusCreated, "")
	ana := &person{
		e: e, tok: token(r), proto: "3",
		since: map[string]any{}, workouts: map[string]map[string]any{}, exercises: map[string]map[string]any{},
		reactions: map[string]map[string]any{}, people: map[string]string{},
	}
	ana.sync()
	if ana.workouts[shown.id] == nil || strings.Contains(ana.raw.String(), gone.id) || strings.Contains(ana.raw.String(), hidden.id) {
		t.Fatalf("first pull after registering: %s", ana.raw.String())
	}
	// And a hidden workout still disappears from a friend made this way.
	ben.push(setPrivate(shown.id, true))
	ana.sync()
	if len(ana.workouts) != 0 {
		t.Fatal("hidden workout is still there")
	}
}

// The default is the owner's alone. Friends can't read it, and changing it
// doesn't tell them that anything happened.
func TestPrivateByDefaultIsOnlyForItsOwner(t *testing.T) {
	e, ben, ana, cal, _ := gang(t)
	ben.proto, ana.proto = strconv.Itoa(version.ProtocolVersion), strconv.Itoa(version.ProtocolVersion)
	profile := func(p *person) map[string]any {
		t.Helper()
		p.e.proto = p.proto
		r := e.pull(p.tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		return r.body["profile"].(map[string]any)
	}
	set := func(v any) map[string]any {
		return op("profile", ben.id.String(), map[string]any{"privateByDefault": v})
	}

	if got := profile(ben)["privateByDefault"]; got != false {
		t.Fatalf("privateByDefault starts as %v, want false", got)
	}
	shown := newSession()
	ben.push(shown.ops("Shown", nil)...)
	ana.sync()
	cal.sync()
	anaCursor, calCursor := ana.cursor, cal.cursor
	e.rec.take()

	ben.push(set(true))
	if e.rec.take()[ben.id] {
		t.Fatal("changing the default nudged friends")
	}
	if got := profile(ben)["privateByDefault"]; got != true {
		t.Fatalf("privateByDefault = %v, want true", got)
	}
	equal(t, "bad values", ben.try(set(nil), set("true"), set(1)), []string{"invalid", "invalid", "invalid"})

	// Nobody can write another user's.
	if got := ana.try(set(false)); got[0] == "applied" {
		t.Fatal("ana changed ben's default")
	}
	// An older app's profile edits leave it alone.
	for _, proto := range []string{"1", "2", "3", "4"} {
		ben.proto = proto
		ben.push(op("profile", ben.id.String(), map[string]any{"weightUnit": "lb"}))
		if got := profile(ben)["privateByDefault"]; got != true {
			t.Fatalf("after a protocol %s edit privateByDefault = %v, want true", proto, got)
		}
	}
	// It only says how new workouts start. The app sends that on each create,
	// and the one friends already see stays.
	ana.sync()
	cal.sync()
	if ana.cursor != anaCursor || cal.cursor != calCursor {
		t.Fatal("changing the default moved friends' cursor")
	}
	if ana.workouts[shown.id] == nil {
		t.Fatal("changing the default hid an old workout")
	}

	// Every endpoint that says something about someone else, on every version.
	ben.proto = "3"
	invite := ben.call("POST", "/v1/invites", nil)
	wantStatus(t, invite, http.StatusCreated, "")
	eve := newPerson(e, "eve")
	for _, r := range []resp{
		eve.call("GET", "/v1/invites/"+invite.str("token"), nil),
		eve.call("POST", "/v1/invites/"+invite.str("token")+"/accept", nil),
		ana.call("GET", "/v1/me", nil),
		ana.call("GET", "/v1/devices", nil),
	} {
		wantStatus(t, r, http.StatusOK, "")
		if strings.Contains(strings.ToLower(r.raw), "privatebydefault") {
			t.Fatalf("a response carries the default: %s", r.raw)
		}
	}
	_, comment := say(shown.id, "Nice")
	eve.push(comment, eve.clap(shown.id, map[string]any{"emoji": "🔥"}))
	for v := 1; v <= version.ProtocolVersion; v++ {
		eve.proto = strconv.Itoa(v)
		e.proto = eve.proto
		r := e.pull(eve.tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		// Eve's own is false, in her profile. Ben's true would be the only one.
		own := r.body["profile"].(map[string]any)
		if own["id"] != eve.id.String() || own["privateByDefault"] != false {
			t.Fatalf("protocol %d: profile = %v", v, own)
		}
		if n := strings.Count(r.raw, "privateByDefault"); n != 1 {
			t.Fatalf("protocol %d: the default is in the pull %d times, want 1: %s", v, n, r.raw)
		}
		for _, o := range r.body["owners"].([]any) {
			o := o.(map[string]any)
			want := 4
			if v >= syncsvc.ProtocolInbox && o["self"] == false {
				want = 5 // invited
			}
			if len(o) != want {
				t.Fatalf("protocol %d: owner = %v, want %d fields", v, o, want)
			}
		}
	}
}

// Whatever the phone leaves out, friends never see a workout of someone whose
// default is "Only me". Older apps don't know the default at all.
func TestPrivateByDefaultHidesNewWorkouts(t *testing.T) {
	e, ben, _, cal, _ := gang(t)
	latest := strconv.Itoa(version.ProtocolVersion)
	set := func(v bool) map[string]any {
		return op("profile", ben.id.String(), map[string]any{"privateByDefault": v})
	}
	old := newSession()
	ben.push(old.ops("Old", nil)...)
	cal.sync()
	cursor := cal.cursor
	e.rec.take()

	ben.proto = latest
	ben.push(set(true))
	hidden := map[string]session{}
	for _, proto := range []string{"1", "2", "3", latest} {
		ben.proto = proto
		s := newSession()
		hidden[proto] = s
		ops := s.ops("Quiet", nil)
		delete(ops[0]["fields"].(map[string]any), "finishedAt")
		// One op at a time, as from a phone logging a set as it goes.
		for _, o := range ops {
			ben.push(o)
			if e.rec.take()[ben.id] {
				t.Fatalf("protocol %s: friends were nudged", proto)
			}
			cal.sync()
			if cal.cursor != cursor {
				t.Fatalf("protocol %s: friends' counter moved", proto)
			}
		}
		// A later edit from the same phone keeps it hidden.
		ben.push(op("workout", s.id, map[string]any{"title": "Quiet 2", "finishedAt": "2026-12-15T10:00:00.000Z"}))
	}
	// Set and used in one push, both ways.
	ben.proto = latest
	first, second := newSession(), newSession()
	ben.push(append(append([]map[string]any{set(false)}, first.ops("Open", nil)...), append([]map[string]any{set(true)}, second.ops("Quiet", nil)...)...)...)
	// The phone's own answer wins, and an import isn't a new workout.
	shared, imported := newSession(), newSession()
	ben.push(shared.ops("Shared once", false)...)
	ops := imported.ops("Imported", nil)
	ops[0]["fields"].(map[string]any)["source"] = "hevy"
	ben.push(ops...)

	cal.sync()
	for name, s := range map[string]session{"old": old, "set in the same push": first, "shared once": shared, "imported": imported} {
		if cal.workouts[s.id] == nil {
			t.Fatalf("friends can't see the %s workout", name)
		}
	}
	hidden["same push"] = second
	ben.proto = "3"
	ben.sync()
	for name, s := range hidden {
		if strings.Contains(cal.raw.String(), s.id) {
			t.Fatalf("%s: friends received the workout", name)
		}
		// Its owner's phone learns that it's private.
		if ben.workouts[s.id]["private"] != true {
			t.Fatalf("%s: private = %v on the owner's phone", name, ben.workouts[s.id]["private"])
		}
	}
	if strings.Contains(cal.raw.String(), "Quiet") {
		t.Fatal("friends received a title")
	}
}
