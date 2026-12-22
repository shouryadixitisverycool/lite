package sync

import (
	"encoding/base64"
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestDecodeCursorValidation(t *testing.T) {
	epoch := uuid.Must(uuid.NewV7())
	u := uuid.Must(uuid.NewV7())
	enc := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }

	valid, ok := decodeCursor(enc(`{"v":1,"e":"` + epoch.String() + `","o":{"` + u.String() + `":42}}`))
	if !ok || valid.epoch != epoch || valid.owners[u] != 42 {
		t.Fatalf("valid cursor failed: ok=%v cur=%+v", ok, valid)
	}
	// Empty owners object is valid.
	if _, ok := decodeCursor(enc(`{"v":1,"e":"` + epoch.String() + `","o":{}}`)); !ok {
		t.Fatal("empty owners map should be valid")
	}

	badCases := []string{
		"",
		"not-base64!!!",
		enc(`{}`),
		enc(`{"v":2,"e":"` + epoch.String() + `","o":{}}`),
		enc(`{"v":1,"e":"not-a-uuid","o":{}}`),
		enc(`{"v":1,"e":"` + epoch.String() + `"}`),
		enc(`{"v":1,"e":"` + epoch.String() + `","o":null}`),
		enc(`{"v":1,"e":"` + epoch.String() + `","o":{"` + u.String() + `":null}}`),
		enc(`{"v":1,"e":"` + epoch.String() + `","o":{"` + u.String() + `":-1}}`),
		enc(`{"v":1,"e":"` + epoch.String() + `","o":{"` + u.String() + `":1.5}}`),
		enc(`{"v":1,"e":"` + epoch.String() + `","o":{"not-a-uuid":1}}`),
	}
	for _, raw := range badCases {
		if _, ok := decodeCursor(raw); ok {
			t.Errorf("decodeCursor unexpectedly accepted %q", raw)
		}
	}

	// Worst-case cursor at MaxFriends + self with math.MaxInt64 revisions must
	// encode within MaxCursorBytes and round-trip cleanly.
	owners := make([]Owner, MaxFriends+1)
	cur := make(map[uuid.UUID]int64, MaxFriends+1)
	friends := make(map[uuid.UUID]friendship, MaxFriends)
	for i := range owners {
		id := uuid.Must(uuid.NewV7())
		owners[i] = Owner{UserID: id, Self: i == 0}
		cur[id] = math.MaxInt64
		if i > 0 {
			friends[id] = friendship{began: math.MaxInt64}
		}
	}
	encoded, err := encodeCursor(epoch, owners, cur, friends)
	if err != nil {
		t.Fatalf("encodeCursor max friends: %v", err)
	}
	if len(encoded) > MaxCursorBytes {
		t.Fatalf("max-friends cursor is %d bytes, exceeds MaxCursorBytes (%d)", len(encoded), MaxCursorBytes)
	}
	decoded, ok := decodeCursor(encoded)
	if !ok || len(decoded.owners) != MaxFriends+1 {
		t.Fatalf("round-trip failed: ok=%v len=%d", ok, len(decoded.owners))
	}
}

func TestChunkCutAndFilter(t *testing.T) {
	var c ownerChunk
	c.profile = &revProfile{rev: 5}
	for i := range WorkoutChunkSize + 1 {
		rev := int64(i + 1)
		if i == WorkoutChunkSize {
			rev = 20 // ties with previous row at rev 20
		}
		c.workouts = append(c.workouts, revWorkout{rev: rev})
	}
	cut, hi := findCutRev(c)
	if !cut || hi != 20 {
		t.Fatalf("cut=%v hi=%d, want true/20", cut, hi)
	}
	kept := filterChunkBeforeRev(c, hi)
	if kept.profile == nil || len(kept.workouts) != 19 {
		t.Fatalf("kept profile=%v workouts=%d, want non-nil/19", kept.profile != nil, len(kept.workouts))
	}

	// All 21 workouts at the same rev -> filter keeps nothing (triggers whole-rev fallback).
	var sameRev ownerChunk
	for range WorkoutChunkSize + 1 {
		sameRev.workouts = append(sameRev.workouts, revWorkout{rev: 7})
	}
	cut, hi = findCutRev(sameRev)
	if !cut || hi != 7 {
		t.Fatalf("sameRev cut=%v hi=%d", cut, hi)
	}
	if n := chunkTotalRows(filterChunkBeforeRev(sameRev, hi)); n != 0 {
		t.Fatalf("sameRev kept %d rows, want 0", n)
	}
}

func TestFieldValueValidators(t *testing.T) {
	// Integers reject floats and exponents.
	for _, bad := range []string{`1.0`, `1.5`, `1e2`, `"5"`, `null`, `true`} {
		if _, ok := parseInt32(json.RawMessage(bad), 0, 1000); ok {
			t.Errorf("parseInt32 accepted %s", bad)
		}
	}
	if v, ok := parseInt32(json.RawMessage(`42`), 0, 100); !ok || v != 42 {
		t.Fatalf("parseInt32(42) = %d %v", v, ok)
	}

	// RPE accepts 1..10 in 0.5 steps and null.
	for _, good := range []string{`null`, `1`, `1.5`, `8`, `8.5`, `10`} {
		if _, ok := parseNullableRPE(json.RawMessage(good)); !ok {
			t.Errorf("parseNullableRPE rejected %s", good)
		}
	}
	for _, bad := range []string{`0.5`, `10.5`, `8.3`, `"8"`, `true`} {
		if _, ok := parseNullableRPE(json.RawMessage(bad)); ok {
			t.Errorf("parseNullableRPE accepted %s", bad)
		}
	}

	// prKinds rejects duplicates and unknown values.
	if _, ok := parsePRKinds(json.RawMessage(`["weight","oneRm"]`)); !ok {
		t.Fatal("valid prKinds rejected")
	}
	for _, bad := range []string{`["weight","weight"]`, `["unknown"]`, `null`, `"weight"`} {
		if _, ok := parsePRKinds(json.RawMessage(bad)); ok {
			t.Errorf("parsePRKinds accepted %s", bad)
		}
	}

	// Routine exercises enforce 50-entry and 20-set caps and reject unknown fields.
	exID := uuid.Must(uuid.NewV7()).String()
	if _, err := parseRoutineExercises(json.RawMessage(`[{"exerciseId":"` + exID + `","sets":[{"type":"normal","reps":5}]}]`)); err != nil {
		t.Fatalf("valid routine exercises rejected: %v", err)
	}
	if _, err := parseRoutineExercises(json.RawMessage(`[{"exerciseId":"` + exID + `","extra":1,"sets":[]}]`)); err == nil {
		t.Fatal("unknown exercise field accepted")
	}
	if _, err := parseRoutineExercises(json.RawMessage(`[{"exerciseId":"` + exID + `","sets":[{"bogus":1}]}]`)); err == nil {
		t.Fatal("unknown set field accepted")
	}
}

func TestTimestampMarshalMatchesJSONString(t *testing.T) {
	cases := []time.Time{
		time.Date(2026, 12, 15, 9, 30, 0, 123_456_789, time.UTC),
		time.Date(2026, 12, 15, 9, 30, 0, 999_999_999, time.FixedZone("x", -5*3600)),
		time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Unix(0, 0),
	}
	for _, tc := range cases {
		got, err := json.Marshal(Timestamp(tc))
		if err != nil {
			t.Fatal(err)
		}
		want, _ := json.Marshal(tc.UTC().Format(tsFormat))
		if string(got) != string(want) {
			t.Errorf("%v: got %s, want %s", tc, got, want)
		}
	}
}
