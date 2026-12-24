package httpapi

import (
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

func noteID(owner uuid.UUID, exercise string) string {
	return syncsvc.ExerciseNoteID(owner, uuid.MustParse(exercise)).String()
}

func (p *person) note(exercise string, text any) map[string]any {
	return op("exerciseNote", noteID(p.id, exercise), map[string]any{"exerciseId": exercise, "text": text})
}

// notes pulls everything on a new phone and returns note text by exercise ID,
// or nil if the pages have no list of notes.
func (p *person) notes() map[string]any {
	p.e.t.Helper()
	p.e.proto = p.proto
	var out map[string]any
	cursor := ""
	for range 50 {
		r := p.e.pull(p.tok, cursor, 0)
		wantStatus(p.e.t, r, http.StatusOK, "")
		list, ok := r.body["exerciseNotes"].([]any)
		if ok && out == nil {
			out = map[string]any{}
		}
		for _, raw := range list {
			n := raw.(map[string]any)
			if n["ownerId"] != p.id.String() || n["id"] != noteID(p.id, n["exerciseId"].(string)) || len(n) != 5 {
				p.e.t.Fatalf("note = %v", n)
			}
			out[n["exerciseId"].(string)] = n["text"]
		}
		cursor = r.str("cursor")
		if r.body["hasMore"] != true {
			return out
		}
	}
	p.e.t.Fatal("pull never finished")
	return nil
}

func TestExerciseNotes(t *testing.T) {
	e := newSyncEnv(t)
	ben, ana := newPerson(e, "ben"), newPerson(e, "ana")
	latest := strconv.Itoa(version.ProtocolVersion)
	ben.proto, ana.proto = latest, latest
	press, squat := newUUID(), newUUID()

	ben.push(ben.note(press, "Seat 4"), ben.note(squat, "Low bar"))
	// Edit, clear and write again. The row stays, so other phones hear of each.
	id := noteID(ben.id, press)
	for _, text := range []any{"Seat 5", nil, "", "Seat 6"} {
		ben.push(op("exerciseNote", id, map[string]any{"text": text}))
		if got := ben.notes(); len(got) != 2 || got[press] != text || got[squat] != "Low bar" {
			t.Fatalf("after writing %v: notes = %v", text, got)
		}
	}
	// A second phone that made the note offline sends a create for the same row.
	ben.push(ben.note(press, "Seat 7"))
	if got := ben.notes(); len(got) != 2 || got[press] != "Seat 7" {
		t.Fatalf("notes = %v", got)
	}

	long := strings.Repeat("å", 2000)
	ben.push(op("exerciseNote", id, map[string]any{"text": long}))
	other := newUUID()
	equal(t, "refused", ben.try(
		op("exerciseNote", id, map[string]any{"text": long + "å"}),
		op("exerciseNote", id, map[string]any{"text": 1}),
		op("exerciseNote", id, map[string]any{"title": "x"}),
		op("exerciseNote", id, map[string]any{"exerciseId": other}),
		op("exerciseNote", noteID(ben.id, other), map[string]any{"text": "No exercise"}),
		op("exerciseNote", newUUID(), map[string]any{"exerciseId": other, "text": "Any ID"}),
		del("exerciseNote", id),
	), []string{"invalid", "invalid", "invalid", "invalid", "not_found", "invalid", "invalid"})

	// Ana can work out the IDs of Ben's notes. That gets her nothing, and the
	// answers don't tell her which ones exist.
	probe := func(exercise string) []any {
		id := noteID(ben.id, exercise)
		r := ana.call("POST", "/v1/sync/push", map[string]any{"ops": []any{
			op("exerciseNote", id, map[string]any{"text": "Hi"}),
			op("exerciseNote", id, map[string]any{"exerciseId": exercise, "text": "Mine now"}),
			op("exerciseNote", id, map[string]any{"exerciseId": newUUID(), "text": "Mine now"}),
			op("exerciseNote", id, map[string]any{"text": 1}),
			del("exerciseNote", id),
		}})
		wantStatus(t, r, http.StatusOK, "")
		results := r.body["results"].([]any)
		for _, res := range results {
			res := res.(map[string]any)
			if res["status"] != "rejected" || res["current"] != nil {
				t.Fatalf("ana's op = %v, want a bare rejection", res)
			}
			delete(res, "opId")
		}
		return results
	}
	if there, missing := probe(press), probe(other); !reflect.DeepEqual(there, missing) {
		t.Fatalf("ana can tell a note exists:\n%v\n%v", there, missing)
	}
	ben.push(ben.note(other, "Still mine"))
	if got := ben.notes(); got[press] != long || got[other] != "Still mine" {
		t.Fatalf("ana changed ben's notes: %v", got)
	}

	// More than one chunk.
	for ids := range slices.Chunk(make([]struct{}, 450), 150) {
		var ops []map[string]any
		for range ids {
			ops = append(ops, ben.note(newUUID(), "Many"))
		}
		ben.push(ops...)
	}
	if got := ben.notes(); len(got) != 453 {
		t.Fatalf("%d notes, want 453", len(got))
	}
	// Older apps get no list, and their pulls still finish.
	for _, proto := range []string{"1", "3", "4"} {
		ben.proto = proto
		if got := ben.notes(); got != nil {
			t.Fatalf("protocol %s got notes", proto)
		}
	}
}

// Friends can't get a note through any endpoint, and don't hear that one changed.
func TestExerciseNotesAreOnlyForTheirOwner(t *testing.T) {
	const secret = "Seat 4 for my bad knee"
	e, ben, ana, cal, _ := gang(t)
	latest := strconv.Itoa(version.ProtocolVersion)
	ben.proto = latest

	// Ben trains the exercise in the open, with a custom exercise and a routine.
	s := newSession()
	ben.push(op("customExercise", s.exercise, map[string]any{
		"name": "Sled", "kind": "weightReps", "equipment": "machine", "primaryMuscles": []string{"quadriceps"}, "secondaryMuscles": []string{},
	}))
	ben.push(s.ops("Legs", nil)...)
	ana.sync()
	cal.sync()
	anaCursor, calCursor := ana.cursor, cal.cursor
	e.rec.take()

	ben.push(ben.note(s.exercise, secret))
	if e.rec.take()[ben.id] {
		t.Fatal("a note nudged friends")
	}
	ana.sync()
	cal.sync()
	if ana.cursor != anaCursor || cal.cursor != calCursor {
		t.Fatal("a note moved friends' cursor")
	}

	// A new workout with the exercise, a reaction and a comment on it.
	next := newSession()
	next.exercise = s.exercise
	ben.push(next.ops("Legs again", nil)...)
	_, comment := say(next.id, "Nice")
	ana.push(comment, ana.clap(next.id, nil))
	invite := ben.call("POST", "/v1/invites", nil)
	wantStatus(t, invite, http.StatusCreated, "")
	eve := newPerson(e, "eve")
	clean := func(what string, r resp) {
		t.Helper()
		wantStatus(t, r, http.StatusOK, "")
		if strings.Contains(r.raw, secret) || strings.Contains(r.raw, noteID(ben.id, s.exercise)) {
			t.Fatalf("%s carries the note: %s", what, r.raw)
		}
	}
	clean("invite", eve.call("GET", "/v1/invites/"+invite.str("token"), nil))
	clean("accept", eve.call("POST", "/v1/invites/"+invite.str("token")+"/accept", nil))
	clean("me", ana.call("GET", "/v1/me", nil))
	clean("friend's push", ana.call("POST", "/v1/sync/push", map[string]any{"ops": []any{
		op("exerciseNote", noteID(ben.id, s.exercise), map[string]any{"text": "x"}),
		op("exerciseNote", noteID(ben.id, s.exercise), map[string]any{"exerciseId": s.exercise}),
	}}))
	for v := 1; v <= version.ProtocolVersion; v++ {
		e.proto = strconv.Itoa(v)
		for name, p := range map[string]*person{"ana": ana, "eve": eve} {
			r := e.pull(p.tok, "", 0)
			clean(name+"'s pull on protocol "+e.proto, r)
			if !strings.Contains(r.raw, next.id) {
				t.Fatalf("%s can't see the workout", name)
			}
			list, ok := r.body["exerciseNotes"].([]any)
			if ok != (v >= syncsvc.ProtocolNotes) || len(list) != 0 {
				t.Fatalf("protocol %d: exerciseNotes = %v", v, r.body["exerciseNotes"])
			}
		}
	}
	if got := ben.notes(); got[s.exercise] != secret {
		t.Fatalf("ben's notes = %v", got)
	}
}
