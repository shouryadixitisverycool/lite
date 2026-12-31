package httpapi

import (
	"context"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	syncsvc "github.com/shouryadixitisverycool/lite/server/internal/sync"
	"github.com/shouryadixitisverycool/lite/server/internal/version"
)

const inboxAll = "all"

func markID(owner uuid.UUID, key string) string { return syncsvc.InboxMarkID(owner, key).String() }

// mark writes how far p has read or cleared key. An empty time is left out.
func (p *person) mark(key, seenAt, clearedAt string) map[string]any {
	f := map[string]any{"key": key}
	if seenAt != "" {
		f["seenAt"] = seenAt
	}
	if clearedAt != "" {
		f["clearedAt"] = clearedAt
	}
	return op("inboxMark", markID(p.id, key), f)
}

// marks pulls everything on a new phone and returns [seenAt, clearedAt] by key,
// or nil if the pages have no list of marks.
func (p *person) marks() map[string][2]any {
	p.e.t.Helper()
	p.e.proto = p.proto
	var out map[string][2]any
	cursor := ""
	for range 50 {
		r := p.e.pull(p.tok, cursor, 0)
		wantStatus(p.e.t, r, http.StatusOK, "")
		list, ok := r.body["inboxMarks"].([]any)
		if ok && out == nil {
			out = map[string][2]any{}
		}
		for _, raw := range list {
			n := raw.(map[string]any)
			if n["ownerId"] != p.id.String() || n["id"] != markID(p.id, n["key"].(string)) || len(n) != 6 {
				p.e.t.Fatalf("mark = %v", n)
			}
			out[n["key"].(string)] = [2]any{n["seenAt"], n["clearedAt"]}
		}
		cursor = r.str("cursor")
		if r.body["hasMore"] != true {
			return out
		}
	}
	p.e.t.Fatal("pull never finished")
	return nil
}

func TestInboxMarks(t *testing.T) {
	e := newSyncEnv(t)
	ben, ana := newPerson(e, "ben"), newPerson(e, "ana")
	latest := strconv.Itoa(version.ProtocolVersion)
	ben.proto, ana.proto = latest, latest
	const (
		mon = "2026-12-14T09:00:00.000Z"
		tue = "2026-12-15T09:00:00.000Z"
		wed = "2026-12-16T09:00:00.000Z"
	)
	workout := "cheer:" + newUUID()
	want := func(what string, all, one [2]any) {
		t.Helper()
		if got := ben.marks(); len(got) != 2 || got[inboxAll] != all || got[workout] != one {
			t.Fatalf("%s: marks = %v", what, got)
		}
	}

	ben.push(ben.mark(inboxAll, tue, ""), ben.mark(workout, "", tue))
	want("created", [2]any{tue, nil}, [2]any{nil, tue})
	// A phone that was offline since Monday can't bring anything back.
	ben.push(ben.mark(inboxAll, mon, ""), ben.mark(workout, mon, mon))
	want("older", [2]any{tue, nil}, [2]any{mon, tue})
	// Several for one row in one push, in any order, with and without the key.
	ben.push(ben.mark(inboxAll, wed, ""), ben.mark(inboxAll, tue, mon),
		op("inboxMark", markID(ben.id, workout), map[string]any{"clearedAt": wed}))
	want("newer", [2]any{wed, mon}, [2]any{mon, wed})

	// A clock that runs ahead stops at the server's time.
	before := time.Now().Add(-time.Minute)
	ben.push(ben.mark("month:2026-11", "2999-01-01T00:00:00.000Z", ""))
	seen, err := time.Parse(time.RFC3339, ben.marks()["month:2026-11"][0].(string))
	if err != nil || seen.Before(before) || seen.After(time.Now().Add(time.Minute)) {
		t.Fatalf("seenAt = %v, %v", seen, err)
	}

	// Ben's other phone has a cursor, and gets only what changed after it.
	ben.sync()
	cursor := ben.cursor
	ben.push(ben.mark(workout, wed, ""))
	r := e.pull(ben.tok, cursor, 0)
	wantStatus(t, r, http.StatusOK, "")
	list, _ := r.body["inboxMarks"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["key"] != workout || list[0].(map[string]any)["seenAt"] != wed {
		t.Fatalf("after the cursor: marks = %v", list)
	}

	id, other := markID(ben.id, inboxAll), "friend:"+newUUID()
	bad := func(key string) map[string]any { return ben.mark(key, tue, "") }
	equal(t, "refused", ben.try(
		op("inboxMark", id, map[string]any{"seenAt": nil}),
		op("inboxMark", id, map[string]any{"clearedAt": "yesterday"}),
		op("inboxMark", id, map[string]any{"title": "x"}),
		op("inboxMark", id, map[string]any{"key": other}),
		op("inboxMark", markID(ben.id, other), map[string]any{"seenAt": tue}),
		op("inboxMark", newUUID(), map[string]any{"key": other, "seenAt": tue}),
		bad(""), bad("a b"), bad("é"), bad(strings.Repeat("a", 101)),
		del("inboxMark", id),
	), []string{"invalid", "invalid", "invalid", "invalid", "not_found", "invalid", "invalid", "invalid", "invalid", "invalid", "invalid"})

	// A refused change to his own mark brings back what the server has.
	r = ben.call("POST", "/v1/sync/push", map[string]any{"ops": []any{
		op("inboxMark", id, map[string]any{"title": "x"}),
	}})
	wantStatus(t, r, http.StatusOK, "")
	current, _ := r.body["results"].([]any)[0].(map[string]any)["current"].(map[string]any)
	if current["key"] != inboxAll || current["seenAt"] != wed || current["clearedAt"] != mon {
		t.Fatalf("current = %v", current)
	}

	// Ana can work out the IDs of Ben's marks. That gets her nothing, and the
	// answers don't tell her which ones exist.
	probe := func(key string) []any {
		id := markID(ben.id, key)
		r := ana.call("POST", "/v1/sync/push", map[string]any{"ops": []any{
			op("inboxMark", id, map[string]any{"seenAt": wed}),
			op("inboxMark", id, map[string]any{"key": key, "seenAt": wed}),
			del("inboxMark", id),
		}})
		wantStatus(t, r, http.StatusOK, "")
		results := r.body["results"].([]any)
		for _, raw := range results {
			res := raw.(map[string]any)
			if res["status"] != "rejected" || res["current"] != nil {
				t.Fatalf("ana's op: %v", res)
			}
			delete(res, "opId")
		}
		return results
	}
	if there, missing := probe(inboxAll), probe(other); !reflect.DeepEqual(there, missing) {
		t.Fatalf("ana can tell a mark exists:\n%v\n%v", there, missing)
	}

	// More than one chunk.
	for ids := range slices.Chunk(make([]struct{}, 450), 150) {
		var ops []map[string]any
		for range ids {
			ops = append(ops, ben.mark("cheer:"+newUUID(), "", tue))
		}
		ben.push(ops...)
	}
	if got := ben.marks(); len(got) != 453 || got[inboxAll] != [2]any{wed, mon} {
		t.Fatalf("%d marks, want 453", len(got))
	}
	// Older apps get no list, and their pulls still finish.
	for _, proto := range []string{"1", "3", "5", "7"} {
		ben.proto = proto
		if got := ben.marks(); got != nil {
			t.Fatalf("protocol %s got marks", proto)
		}
	}
}

// What Ben has read is nobody else's business, and neither is when.
func TestInboxMarksAreOnlyForTheirOwner(t *testing.T) {
	e, ben, ana, _, _ := gang(t)
	ben.proto = strconv.Itoa(version.ProtocolVersion)
	ana.sync()
	cursor := ana.cursor
	e.rec.take()
	const key = "cheer:read-by-ben"
	ben.push(ben.mark(key, "2026-12-14T09:00:00.000Z", ""))
	if e.rec.take()[ben.id] {
		t.Fatal("a mark nudged friends")
	}
	ana.sync()
	if ana.cursor != cursor {
		t.Fatal("a mark moved a friend's cursor")
	}
	for v := 1; v <= version.ProtocolVersion; v++ {
		e.proto = strconv.Itoa(v)
		r := e.pull(ana.tok, "", 0)
		wantStatus(t, r, http.StatusOK, "")
		if strings.Contains(r.raw, key) || strings.Contains(r.raw, markID(ben.id, key)) {
			t.Fatalf("protocol %d carries the mark: %s", v, r.raw)
		}
		list, ok := r.body["inboxMarks"].([]any)
		if ok != (v >= syncsvc.ProtocolInbox) || len(list) != 0 {
			t.Fatalf("protocol %d: inboxMarks = %v", v, r.body["inboxMarks"])
		}
	}
}

// Only whoever made the invite learns that it was accepted, for a friend invite
// and for a sign-up code.
func TestOwnersSayWhoWasInvited(t *testing.T) {
	e := newSyncEnv(t)
	benID, _, ben := e.registerUser("ben")
	anaID, _, ana := e.registerUser("ana")
	e.befriend(ben, ana)
	r := e.register(e.serverInvite(ben), "cal", "correct horse battery")
	wantStatus(t, r, http.StatusCreated, "")
	cal := token(r)
	calID := r.body["user"].(map[string]any)["id"].(string)

	want := func(who, tok string, want map[string]any) {
		t.Helper()
		// Again with the cursor, when there's nothing new to send.
		cursor := ""
		for range 2 {
			r := e.pull(tok, cursor, 0)
			wantStatus(t, r, http.StatusOK, "")
			got := map[string]any{}
			for _, raw := range r.body["owners"].([]any) {
				o := raw.(map[string]any)
				if v, ok := o["invited"]; ok {
					got[o["userId"].(string)] = v
				}
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("%s: invited = %v, want %v", who, got, want)
			}
			cursor = r.str("cursor")
		}
	}
	e.proto = strconv.Itoa(version.ProtocolVersion)
	want("ben", ben, map[string]any{anaID.String(): true, calID: true})
	want("ana", ana, map[string]any{benID.String(): false})
	want("cal", cal, map[string]any{benID.String(): false})
	e.proto = "7"
	want("an older app", ben, map[string]any{})

	// Friends again, and this time Ana asked.
	wantStatus(t, e.call("DELETE", "/v1/friends/"+anaID.String(), ben, nil), http.StatusNoContent, "")
	e.befriend(ana, ben)
	e.proto = strconv.Itoa(version.ProtocolVersion)
	want("ben, asked by ana", ben, map[string]any{anaID.String(): false, calID: true})
	want("ana, who asked", ana, map[string]any{benID.String(): true})

	// The server never knew who asked for friendships older than the column.
	if _, err := e.pool.Exec(context.Background(), `UPDATE friendships SET invited = DEFAULT`); err != nil {
		t.Fatal(err)
	}
	want("ana, friends since before", ana, map[string]any{benID.String(): false})
}
