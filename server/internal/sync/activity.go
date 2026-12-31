package sync

import (
	"time"

	"github.com/google/uuid"
)

// ActivityKind names something a push did that a friend may want to hear
// about. The values are also the notification categories on the wire and the
// Android channel IDs, so never rename one.
type ActivityKind string

// The activities Push reports. A new one needs a case in activityLog.add, a
// rule and a query in internal/push, and a channel and text in the app's
// push-notifications module.
const (
	ActivityStarted  ActivityKind = "friendStarted"
	ActivityFinished ActivityKind = "friendFinished"
	ActivityPR       ActivityKind = "friendPr"
	ActivityReaction ActivityKind = "reaction"
	ActivityComment  ActivityKind = "comment"
	// ActivityAnswer is a comment on a workout, for the others who commented on it.
	ActivityAnswer ActivityKind = "answer"
	// ActivityJoined is someone accepting an invite, for whoever made it.
	ActivityJoined ActivityKind = "joined"
)

// Activity is one thing that happened: an applied operation, or an accepted invite.
type Activity struct {
	Kind      ActivityKind
	ActorID   uuid.UUID
	WorkoutID uuid.UUID // uuid.Nil for ActivityJoined
	// SubjectID is what can alert only once: the comment, the user whose invite
	// it was, or the workout for every other kind.
	SubjectID  uuid.UUID
	OccurredAt time.Time // the phone's clock, or the server's for a comment or an invite
}

// ActivitySink receives what a push did, or who accepted an invite, after the
// transaction commits. It
// runs on the request goroutine, so it must return at once and can't fail.
type ActivitySink interface {
	RecordActivity([]Activity)
}

// activityLog collects activities while Push applies operations. It reads the
// operations rather than the resulting rows, because only the operation tells
// a PR set just now from one a recompute or a Hevy import found: completing a
// set sends completedAt and prKinds together, correcting one sends the new
// numbers with prKinds, and a recompute sends prKinds alone.
type activityLog struct {
	known map[uuid.UUID]struct{} // workouts and comments that existed before this push
	list  []Activity
}

func newActivityLog(state *pushState) *activityLog {
	l := &activityLog{known: make(map[uuid.UUID]struct{}, len(state.workouts)+len(state.comments))}
	for id := range state.workouts {
		l.known[id] = struct{}{}
	}
	for id := range state.comments {
		l.known[id] = struct{}{}
	}
	return l
}

// add looks at one applied operation. A nil log records nothing.
func (l *activityLog) add(userID uuid.UUID, op *parsedOp, state *pushState, now time.Time) {
	if l == nil || op.kind != KindUpsert {
		return
	}
	record := func(kind ActivityKind, workoutID uuid.UUID, at time.Time) {
		l.list = append(l.list, Activity{Kind: kind, ActorID: userID, WorkoutID: workoutID, SubjectID: workoutID, OccurredAt: at})
	}
	switch op.entity {
	case EntityWorkout:
		w := state.workouts[op.id]
		if w == nil || w.source != "app" {
			return
		}
		if at, ok := timeField(op, "finishedAt"); ok {
			record(ActivityFinished, op.id, at)
			return
		}
		if _, existed := l.known[op.id]; existed {
			return // an edit
		}
		if at, ok := timeField(op, "startedAt"); ok {
			record(ActivityStarted, op.id, at)
		}
	case EntitySet:
		prs, ok := parsePRKinds(op.fields["prKinds"])
		if !ok || len(prs) == 0 {
			return
		}
		set := state.sets[op.id]
		if set == nil {
			return
		}
		at, ok := timeField(op, "completedAt")
		second := false // the record comes from the side logged second
		if !ok {
			at, ok = timeField(op, "otherCompletedAt")
			second = ok
		}
		if !ok {
			if set.completedAt == nil || !changesSet(op) {
				return
			}
			at = *set.completedAt
			if set.otherCompletedAt != nil && changesOtherSide(op) {
				at, second = *set.otherCompletedAt, true
			}
		}
		w := state.workouts[set.workoutID]
		if w == nil || w.source != "app" {
			return
		}
		// A side added after the finish is an edit to the history. The push
		// service can't tell, because the first side was in the session.
		if second && w.finishedAt != nil && at.After(*w.finishedAt) {
			return
		}
		record(ActivityPR, set.workoutID, at)
	case EntityReaction:
		r := state.reactions[op.id]
		if r == nil || r.removed {
			return
		}
		// Reactions carry no time of their own. The operation ID does.
		at := now
		if op.raw.OpID.Version() == 7 {
			sec, nsec := op.raw.OpID.Time().UnixTime()
			at = time.Unix(sec, nsec)
		}
		record(ActivityReaction, r.workoutID, at)
	case EntityComment:
		c := state.comments[op.id]
		if c == nil {
			return
		}
		if _, existed := l.known[op.id]; existed {
			return // the same comment sent again
		}
		// The server's time, like the comment's own createdAt.
		a := Activity{Kind: ActivityAnswer, ActorID: userID, WorkoutID: c.workoutID, SubjectID: c.id, OccurredAt: now}
		l.list = append(l.list, a)
		if c.targetOwnerID != userID {
			a.Kind = ActivityComment
			l.list = append(l.list, a)
		}
	}
}

// RecordJoined tells inviterID's phones that userID accepted their invite. Call
// it after the friendship is committed.
func (s *Service) RecordJoined(userID, inviterID uuid.UUID) {
	if s.activity != nil {
		s.activity.RecordActivity([]Activity{{Kind: ActivityJoined, ActorID: userID, SubjectID: inviterID, OccurredAt: s.now()}})
	}
}

// changesSet reports whether a set operation changes what was lifted, or turns
// a warm-up into a set that counts.
func changesSet(op *parsedOp) bool {
	for _, f := range []string{"type", "weightG", "reps", "durationS", "distanceM", "side", "otherWeightG", "otherReps"} {
		if _, ok := op.fields[f]; ok {
			return true
		}
	}
	return false
}

// changesOtherSide reports whether a set operation corrects the side that was
// logged second. It then counts from that side's time, not the first one's.
func changesOtherSide(op *parsedOp) bool {
	_, weight := op.fields["otherWeightG"]
	_, reps := op.fields["otherReps"]
	return weight || reps
}

// timeField returns a timestamp the operation sets, and false if it leaves the
// field alone or clears it.
func timeField(op *parsedOp, name string) (time.Time, bool) {
	raw, ok := op.fields[name]
	if !ok {
		return time.Time{}, false
	}
	t, ok := parseNullableTimestamp(raw)
	if !ok || t == nil {
		return time.Time{}, false
	}
	return *t, true
}
