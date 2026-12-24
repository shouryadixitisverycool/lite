package sync

import (
	"testing"

	"github.com/google/uuid"
)

// The app makes the same ID: see packages/core/src/protocol/ids.test.ts.
func TestExerciseNoteID(t *testing.T) {
	got := ExerciseNoteID(
		uuid.MustParse("0193c8a1-0000-7000-8000-000000000001"),
		uuid.MustParse("0193c8a1-0000-7000-8000-0000000000aa"),
	).String()
	if want := "f2f4b633-cdfb-59ac-b6ef-e2d347d539d1"; got != want {
		t.Fatalf("ExerciseNoteID = %s, want %s", got, want)
	}
}
