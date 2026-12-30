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

func settingID(owner uuid.UUID, exercise string) string {
	return syncsvc.ExerciseSettingID(owner, uuid.MustParse(exercise)).String()
}

func (p *person) setting(exercise string, doneAs any) map[string]any {
	return op("exerciseSetting", settingID(p.id, exercise), map[string]any{"exerciseId": exercise, "doneAs": doneAs})
}

// settings pulls everything on a new phone and returns how each exercise is done
// by exercise ID, or nil if the pages have no list of settings.
func (p *person) settings() map[string]any {
	p.e.t.Helper()
	p.e.proto = p.proto
	var out map[string]any
	cursor := ""
	for range 50 {
		r := p.e.pull(p.tok, cursor, 0)
		wantStatus(p.e.t, r, http.StatusOK, "")
		list, ok := r.body["exerciseSettings"].([]any)
		if ok && out == nil {
			out = map[string]any{}
		}
		for _, raw := range list {
			n := raw.(map[string]any)
			if n["ownerId"] != p.id.String() || n["id"] != settingID(p.id, n["exerciseId"].(string)) || len(n) != 5 {
				p.e.t.Fatalf("setting = %v", n)
			}
			out[n["exerciseId"].(string)] = n["doneAs"]
		}
		cursor = r.str("cursor")
		if r.body["hasMore"] != true {
			return out
		}
	}
	p.e.t.Fatal("pull never finished")
	return nil
}

func TestExerciseSettings(t *testing.T) {
	e := newSyncEnv(t)
	ben, ana := newPerson(e, "ben"), newPerson(e, "ana")
	latest := strconv.Itoa(version.ProtocolVersion)
	ben.proto, ana.proto = latest, latest
	press, squat := newUUID(), newUUID()

	ben.push(ben.setting(press, "leftRight"), ben.setting(squat, "once"))
	id := settingID(ben.id, press)
	for _, doneAs := range []any{"once", "each", "leftRight", "left", "right"} {
		ben.push(op("exerciseSetting", id, map[string]any{"doneAs": doneAs}))
		if got := ben.settings(); len(got) != 2 || got[press] != doneAs || got[squat] != "once" {
			t.Fatalf("after writing %v: settings = %v", doneAs, got)
		}
	}
	// A second phone that chose it offline sends a create for the same row.
	ben.push(ben.setting(press, "each"))
	if got := ben.settings(); len(got) != 2 || got[press] != "each" {
		t.Fatalf("settings = %v", got)
	}

	other := newUUID()
	equal(t, "refused", ben.try(
		op("exerciseSetting", id, map[string]any{"doneAs": "both"}),
		op("exerciseSetting", id, map[string]any{"doneAs": nil}),
		op("exerciseSetting", id, map[string]any{"doneAs": 1}),
		op("exerciseSetting", id, map[string]any{"title": "x"}),
		op("exerciseSetting", id, map[string]any{"exerciseId": other}),
		op("exerciseSetting", settingID(ben.id, other), map[string]any{"doneAs": "once"}),
		op("exerciseSetting", settingID(ben.id, other), map[string]any{"exerciseId": other}),
		op("exerciseSetting", newUUID(), map[string]any{"exerciseId": other, "doneAs": "once"}),
		del("exerciseSetting", id),
	), []string{"invalid", "invalid", "invalid", "invalid", "invalid", "not_found", "not_found", "invalid", "invalid"})

	// Ana can work out the IDs of Ben's settings. That gets her nothing, and the
	// answers don't tell her which ones exist.
	probe := func(exercise string) []any {
		id := settingID(ben.id, exercise)
		r := ana.call("POST", "/v1/sync/push", map[string]any{"ops": []any{
			op("exerciseSetting", id, map[string]any{"doneAs": "left"}),
			op("exerciseSetting", id, map[string]any{"exerciseId": exercise, "doneAs": "left"}),
			op("exerciseSetting", id, map[string]any{"exerciseId": newUUID(), "doneAs": "left"}),
			op("exerciseSetting", id, map[string]any{"doneAs": 1}),
			del("exerciseSetting", id),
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
		t.Fatalf("ana can tell a setting exists:\n%v\n%v", there, missing)
	}
	if got := ben.settings(); got[press] != "each" {
		t.Fatalf("ana changed ben's settings: %v", got)
	}

	// More than one chunk.
	for ids := range slices.Chunk(make([]struct{}, 450), 150) {
		var ops []map[string]any
		for range ids {
			ops = append(ops, ben.setting(newUUID(), "left"))
		}
		ben.push(ops...)
	}
	if got := ben.settings(); len(got) != 452 {
		t.Fatalf("%d settings, want 452", len(got))
	}
	// Older apps get no list, and their pulls still finish.
	for _, proto := range []string{"1", "3", "5", "6"} {
		ben.proto = proto
		if got := ben.settings(); got != nil {
			t.Fatalf("protocol %s got settings", proto)
		}
	}
}

// Friends can't get a setting through any endpoint, and don't hear that one changed.
func TestExerciseSettingsAreOnlyForTheirOwner(t *testing.T) {
	e, ben, ana, cal, _ := gang(t)
	ben.proto = strconv.Itoa(version.ProtocolVersion)
	s := newSession()
	ben.push(op("customExercise", s.exercise, map[string]any{
		"name": "Sled", "kind": "weightReps", "equipment": "machine", "primaryMuscles": []string{"quadriceps"}, "secondaryMuscles": []string{},
	}))
	ben.push(s.ops("Legs", nil)...)
	ana.sync()
	cal.sync()
	anaCursor, calCursor := ana.cursor, cal.cursor
	e.rec.take()

	ben.push(ben.setting(s.exercise, "leftRight"))
	if e.rec.take()[ben.id] {
		t.Fatal("a setting nudged friends")
	}
	ana.sync()
	cal.sync()
	if ana.cursor != anaCursor || cal.cursor != calCursor {
		t.Fatal("a setting moved friends' cursor")
	}

	for v := 1; v <= version.ProtocolVersion; v++ {
		e.proto = strconv.Itoa(v)
		r := e.pull(ana.tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		if !strings.Contains(r.raw, s.id) {
			t.Fatal("ana can't see the workout")
		}
		if strings.Contains(r.raw, settingID(ben.id, s.exercise)) || strings.Contains(r.raw, "leftRight") {
			t.Fatalf("protocol %d carries the setting: %s", v, r.raw)
		}
		list, ok := r.body["exerciseSettings"].([]any)
		if ok != (v >= syncsvc.ProtocolExerciseSettings) || len(list) != 0 {
			t.Fatalf("protocol %d: exerciseSettings = %v", v, r.body["exerciseSettings"])
		}
	}
	if got := ben.settings(); got[s.exercise] != "leftRight" {
		t.Fatalf("ben's settings = %v", got)
	}
}
