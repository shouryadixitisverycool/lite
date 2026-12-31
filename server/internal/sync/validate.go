package sync

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Entity names on the wire.
const (
	EntityProfile         = "profile"
	EntityWorkout         = "workout"
	EntityExerciseEntry   = "exerciseEntry"
	EntitySet             = "set"
	EntityCustomExercise  = "customExercise"
	EntityRoutine         = "routine"
	EntityRoutineFolder   = "routineFolder"
	EntityBodyWeight      = "bodyWeight"
	EntityReaction        = "reaction"
	EntityComment         = "comment"
	EntityExerciseNote    = "exerciseNote"
	EntityExerciseSetting = "exerciseSetting"
	EntityInboxMark       = "inboxMark"
)

// Operation kinds on the wire.
const (
	KindUpsert = "upsert"
	KindDelete = "delete"
)

func isValidEntity(e string) bool {
	switch e {
	case EntityProfile, EntityWorkout, EntityExerciseEntry, EntitySet,
		EntityCustomExercise, EntityRoutine, EntityRoutineFolder, EntityBodyWeight, EntityReaction, EntityComment,
		EntityExerciseNote, EntityExerciseSetting, EntityInboxMark:
		return true
	default:
		return false
	}
}

func isDeletableEntity(e string) bool {
	switch e {
	case EntityWorkout, EntityExerciseEntry, EntitySet, EntityRoutine, EntityRoutineFolder, EntityBodyWeight, EntityComment:
		return true
	default:
		return false
	}
}

// isValidInboxKey allows what the app builds keys from: a kind, colons and IDs.
// The server never looks inside one, so a newer app can add kinds.
func isValidInboxKey(s string) bool {
	if s == "" || len(s) > maxInboxKeyLen {
		return false
	}
	for i := range len(s) {
		c := s[i]
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == ':'
		if !ok {
			return false
		}
	}
	return true
}

func isValidDoneAs(s string) bool {
	switch s {
	case "once", "each", "leftRight", "left", "right":
		return true
	default:
		return false
	}
}

func isValidWeightUnit(s string) bool {
	return s == "kg" || s == "lb"
}

func isValidWorkoutSource(s string) bool {
	return s == "app" || s == "hevy"
}

func isValidSetType(s string) bool {
	switch s {
	case "normal", "warmup", "drop", "failure":
		return true
	default:
		return false
	}
}

// isValidReactionEmoji keeps free text out of reactions. Keep the list in step
// with REACTION_EMOJI in packages/core/src/protocol/constants.ts.
func isValidReactionEmoji(s string) bool {
	switch s {
	case DefaultReactionEmoji, "🔥", "💪", "\u2764\ufe0f", "😂", "🤯":
		return true
	default:
		return false
	}
}

func isValidPRKind(s string) bool {
	switch s {
	case "weight", "reps", "volume", "oneRm", "duration", "distance":
		return true
	default:
		return false
	}
}

func isValidExerciseKind(s string) bool {
	switch s {
	case "weightReps", "repsOnly", "weightedBodyweight", "assistedBodyweight",
		"duration", "weightDuration", "distanceDuration":
		return true
	default:
		return false
	}
}

// ParseUUIDString parses a canonical 36-character hyphenated UUID.
func ParseUUIDString(s string) (uuid.UUID, bool) {
	if len(s) != 36 || s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-' {
		return uuid.Nil, false
	}
	u, err := uuid.Parse(s)
	if err != nil {
		return uuid.Nil, false
	}
	return u, true
}

func isJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

func parseJSONString(raw json.RawMessage) (string, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '"' {
		return "", false
	}
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return "", false
	}
	return s, true
}

func parseJSONUUID(raw json.RawMessage) (uuid.UUID, bool) {
	s, ok := parseJSONString(raw)
	if !ok {
		return uuid.Nil, false
	}
	return ParseUUIDString(s)
}

func parseNullableUUID(raw json.RawMessage) (*uuid.UUID, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	u, ok := parseJSONUUID(raw)
	if !ok {
		return nil, false
	}
	return &u, true
}

func parseText(raw json.RawMessage, minRunes, maxRunes int) (string, bool) {
	s, ok := parseJSONString(raw)
	if !ok {
		return "", false
	}
	if !utf8.ValidString(s) || strings.IndexByte(s, 0) >= 0 {
		return "", false
	}
	n := utf8.RuneCountInString(s)
	if n < minRunes || n > maxRunes {
		return "", false
	}
	return s, true
}

func parseNullableText(raw json.RawMessage, minRunes, maxRunes int) (*string, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	s, ok := parseText(raw, minRunes, maxRunes)
	if !ok {
		return nil, false
	}
	return &s, true
}

func parseTimestamp(raw json.RawMessage) (time.Time, bool) {
	s, ok := parseJSONString(raw)
	if !ok {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

func parseNullableTimestamp(raw json.RawMessage) (*time.Time, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	t, ok := parseTimestamp(raw)
	if !ok {
		return nil, false
	}
	return &t, true
}

func parseInt32(raw json.RawMessage, minVal, maxVal int32) (int32, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) == 0 {
		return 0, false
	}
	// Reject strings, booleans, null, arrays, objects, and fractional numbers.
	first := b[0]
	if first != '-' && (first < '0' || first > '9') {
		return 0, false
	}
	if bytes.ContainsAny(b, ".eE") {
		return 0, false
	}
	n, err := strconv.ParseInt(string(b), 10, 32)
	if err != nil {
		return 0, false
	}
	v := int32(n)
	if v < minVal || v > maxVal {
		return 0, false
	}
	return v, true
}

func parseNullableInt32(raw json.RawMessage, minVal, maxVal int32) (*int32, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	v, ok := parseInt32(raw, minVal, maxVal)
	if !ok {
		return nil, false
	}
	return &v, true
}

func parseBool(raw json.RawMessage) (bool, bool) {
	b := bytes.TrimSpace(raw)
	if bytes.Equal(b, []byte("true")) {
		return true, true
	}
	if bytes.Equal(b, []byte("false")) {
		return false, true
	}
	return false, false
}

func parseNullableRPE(raw json.RawMessage) (*float64, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	b := bytes.TrimSpace(raw)
	if len(b) == 0 {
		return nil, false
	}
	if b[0] != '-' && (b[0] < '0' || b[0] > '9') {
		return nil, false
	}
	var v float64
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, false
	}
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 1.0 || v > 10.0 {
		return nil, false
	}
	// 0.5 is exact in IEEE 754, so half-integers satisfy v*2 == Trunc(v*2).
	if v*2 != math.Trunc(v*2) {
		return nil, false
	}
	return &v, true
}

func parseJSONObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '{' {
		return nil, false
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil || m == nil {
		return nil, false
	}
	return m, true
}

func parseStringSlice(raw json.RawMessage, maxItems int, check func(string) bool) ([]string, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '[' {
		return nil, false
	}
	var rawItems []json.RawMessage
	if err := json.Unmarshal(b, &rawItems); err != nil {
		return nil, false
	}
	if len(rawItems) > maxItems {
		return nil, false
	}
	out := make([]string, len(rawItems))
	for i, item := range rawItems {
		s, ok := parseJSONString(item)
		if !ok || !check(s) {
			return nil, false
		}
		out[i] = s
	}
	return out, true
}

func parsePRKinds(raw json.RawMessage) ([]string, bool) {
	seen := make(map[string]struct{}, 6)
	return parseStringSlice(raw, 6, func(s string) bool {
		if !isValidPRKind(s) {
			return false
		}
		if _, dup := seen[s]; dup {
			return false
		}
		seen[s] = struct{}{}
		return true
	})
}

func parseMuscles(raw json.RawMessage) ([]string, bool) {
	return parseStringSlice(raw, 50, func(s string) bool {
		if !utf8.ValidString(s) || strings.IndexByte(s, 0) >= 0 {
			return false
		}
		n := utf8.RuneCountInString(s)
		return n >= 1 && n <= 100
	})
}

// parseWeekdays reads a routine's weekdays, 1 (Monday) to 7 (Sunday), and
// returns them in ascending order. It rejects null and duplicates. The result
// is never nil, so an empty list is stored as one.
func parseWeekdays(raw json.RawMessage) ([]int32, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '[' {
		return nil, false
	}
	var items []json.RawMessage
	if err := json.Unmarshal(b, &items); err != nil || len(items) > 7 {
		return nil, false
	}
	days := make([]int32, 0, len(items))
	for _, item := range items {
		d, ok := parseInt32(item, 1, 7)
		if !ok || slices.Contains(days, d) {
			return nil, false
		}
		days = append(days, d)
	}
	slices.Sort(days)
	return days, true
}

// parseNullableSide reads a set's side, or null for an even set.
func parseNullableSide(raw json.RawMessage) (*string, bool) {
	if isJSONNull(raw) {
		return nil, true
	}
	s, ok := parseJSONString(raw)
	if !ok || (s != "left" && s != "right" && s != "leftOnly" && s != "rightOnly") {
		return nil, false
	}
	return &s, true
}

// maxRightSides is every set a routine can hold.
const maxRightSides = 50 * 20

// parseRightSides reads a routine's rightSides. The result is never nil, so an
// empty list is stored as one.
func parseRightSides(raw json.RawMessage) ([]RoutineRightSide, error) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '[' {
		return nil, fmt.Errorf("rightSides must be an array")
	}
	var items []json.RawMessage
	if err := json.Unmarshal(b, &items); err != nil {
		return nil, fmt.Errorf("rightSides must be an array")
	}
	if len(items) > maxRightSides {
		return nil, fmt.Errorf("rightSides exceeds %d items", maxRightSides)
	}
	out := make([]RoutineRightSide, len(items))
	for i, item := range items {
		obj, ok := parseJSONObject(item)
		if !ok {
			return nil, fmt.Errorf("rightSides[%d] must be an object", i)
		}
		rs := &out[i]
		var hasExercise, hasNumber bool
		for k, v := range obj {
			var ok bool
			switch k {
			case "exerciseId":
				rs.ExerciseID, ok = parseJSONUUID(v)
				hasExercise = true
			case "setNumber":
				rs.SetNumber, ok = parseInt32(v, 1, maxRightSides)
				hasNumber = true
			case "weightG":
				rs.WeightG, ok = parseNullableInt32(v, -500_000, 1_000_000)
			case "reps":
				rs.Reps, ok = parseNullableInt32(v, 0, 1000)
			case "rightWeightG":
				rs.RightWeightG, ok = parseNullableInt32(v, -500_000, 1_000_000)
			case "rightReps":
				rs.RightReps, ok = parseNullableInt32(v, 0, 1000)
			default:
				return nil, fmt.Errorf("rightSides[%d]: unknown field %q", i, k)
			}
			if !ok {
				return nil, fmt.Errorf("rightSides[%d].%s is invalid", i, k)
			}
		}
		if !hasExercise || !hasNumber {
			return nil, fmt.Errorf("rightSides[%d] needs exerciseId and setNumber", i)
		}
	}
	return out, nil
}

func parseRoutineExercises(raw json.RawMessage) ([]RoutineExercise, error) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '[' {
		return nil, fmt.Errorf("exercises must be an array")
	}
	var rawEntries []json.RawMessage
	if err := json.Unmarshal(b, &rawEntries); err != nil {
		return nil, fmt.Errorf("exercises must be an array")
	}
	if len(rawEntries) > 50 {
		return nil, fmt.Errorf("exercises exceeds 50 entries")
	}
	out := make([]RoutineExercise, len(rawEntries))
	for i, rawEntry := range rawEntries {
		obj, ok := parseJSONObject(rawEntry)
		if !ok {
			return nil, fmt.Errorf("exercises[%d] must be an object", i)
		}
		var ex RoutineExercise
		var hasExID, hasSets bool
		for k, v := range obj {
			switch k {
			case "exerciseId":
				u, ok := parseJSONUUID(v)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].exerciseId must be a UUID", i)
				}
				ex.ExerciseID = u
				hasExID = true
			case "supersetGroup":
				n, ok := parseNullableInt32(v, math.MinInt32, math.MaxInt32)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].supersetGroup must be an integer or null", i)
				}
				ex.SupersetGroup = n
			case "restSeconds":
				n, ok := parseNullableInt32(v, 0, 3600)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].restSeconds must be 0..3600 or null", i)
				}
				ex.RestSeconds = n
			case "notes":
				s, ok := parseNullableText(v, 0, 2000)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].notes must be a string up to 2000 chars or null", i)
				}
				ex.Notes = s
			case "sets":
				sets, err := parseRoutineSets(v, i)
				if err != nil {
					return nil, err
				}
				ex.Sets = sets
				hasSets = true
			default:
				return nil, fmt.Errorf("exercises[%d]: unknown field %q", i, k)
			}
		}
		if !hasExID {
			return nil, fmt.Errorf("exercises[%d].exerciseId is required", i)
		}
		if !hasSets {
			return nil, fmt.Errorf("exercises[%d].sets is required", i)
		}
		out[i] = ex
	}
	return out, nil
}

func parseRoutineSets(raw json.RawMessage, exIdx int) ([]RoutineSet, error) {
	b := bytes.TrimSpace(raw)
	if len(b) < 2 || b[0] != '[' {
		return nil, fmt.Errorf("exercises[%d].sets must be an array", exIdx)
	}
	var rawSets []json.RawMessage
	if err := json.Unmarshal(b, &rawSets); err != nil {
		return nil, fmt.Errorf("exercises[%d].sets must be an array", exIdx)
	}
	if len(rawSets) > 20 {
		return nil, fmt.Errorf("exercises[%d].sets exceeds 20 sets", exIdx)
	}
	out := make([]RoutineSet, len(rawSets))
	for j, rawSet := range rawSets {
		obj, ok := parseJSONObject(rawSet)
		if !ok {
			return nil, fmt.Errorf("exercises[%d].sets[%d] must be an object", exIdx, j)
		}
		rs := RoutineSet{Type: "normal"}
		for k, v := range obj {
			switch k {
			case "type":
				s, ok := parseJSONString(v)
				if !ok || !isValidSetType(s) {
					return nil, fmt.Errorf("exercises[%d].sets[%d].type is invalid", exIdx, j)
				}
				rs.Type = s
			case "weightG":
				n, ok := parseNullableInt32(v, -500_000, 1_000_000)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].sets[%d].weightG is out of range", exIdx, j)
				}
				rs.WeightG = n
			case "reps":
				n, ok := parseNullableInt32(v, 0, 1000)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].sets[%d].reps is out of range", exIdx, j)
				}
				rs.Reps = n
			case "durationS":
				n, ok := parseNullableInt32(v, 0, 86_400)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].sets[%d].durationS is out of range", exIdx, j)
				}
				rs.DurationS = n
			case "distanceM":
				n, ok := parseNullableInt32(v, 0, 1_000_000)
				if !ok {
					return nil, fmt.Errorf("exercises[%d].sets[%d].distanceM is out of range", exIdx, j)
				}
				rs.DistanceM = n
			default:
				return nil, fmt.Errorf("exercises[%d].sets[%d]: unknown field %q", exIdx, j, k)
			}
		}
		out[j] = rs
	}
	return out, nil
}
