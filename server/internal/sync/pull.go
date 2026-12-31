package sync

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type cursorWire struct {
	V int              `json:"v"`
	E string           `json:"e"`
	O map[string]int64 `json:"o"`
	S map[string]int64 `json:"s,omitempty"`
}

type parsedCursor struct {
	epoch  uuid.UUID
	owners map[uuid.UUID]int64
	// began says which friendship each friend's entry belongs to. See
	// friendship.began.
	began map[uuid.UUID]int64
}

// friendship is what a pull needs to know about one friend.
type friendship struct {
	// since is the friend's friend_rev when the friendship began. Tombstones
	// at or below it are for things the caller was never allowed to see.
	since int64
	// began is the start of the friendship in Unix milliseconds. Unfriending
	// and becoming friends again changes it. 0 for friendships from before
	// cursors recorded it.
	began int64
}

// sharedExerciseSQL is true for a custom_exercises row ce that friends may
// see: a visible workout of the same owner has a completed set of it.
const sharedExerciseSQL = `EXISTS (
	SELECT 1 FROM exercise_entries e
	JOIN workouts w ON w.id = e.workout_id
	JOIN sets st ON st.workout_id = e.workout_id AND st.entry_id = e.id
	WHERE e.owner_id = ce.owner_id AND e.exercise_id = ce.id AND NOT e.deleted
	  AND NOT w.deleted AND NOT w.private
	  AND NOT st.deleted AND st.completed_at IS NOT NULL)`

func decodeCursor(raw string) (*parsedCursor, bool) {
	if len(raw) == 0 || len(raw) > MaxCursorBytes {
		return nil, false
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, false
	}
	top, ok := parseJSONObject(b)
	if !ok {
		return nil, false
	}
	rawV, ok := top["v"]
	if !ok {
		return nil, false
	}
	v, ok := parseInt32(rawV, 1, 1)
	if !ok || v != 1 {
		return nil, false
	}
	rawE, ok := top["e"]
	if !ok {
		return nil, false
	}
	epoch, ok := parseJSONUUID(rawE)
	if !ok {
		return nil, false
	}
	rawO, ok := top["o"]
	if !ok {
		return nil, false
	}
	owners, ok := parseRevMap(rawO)
	if !ok {
		return nil, false
	}
	var began map[uuid.UUID]int64
	if rawS, ok := top["s"]; ok {
		if began, ok = parseRevMap(rawS); !ok {
			return nil, false
		}
	}
	return &parsedCursor{epoch: epoch, owners: owners, began: began}, true
}

func parseRevMap(raw json.RawMessage) (map[uuid.UUID]int64, bool) {
	obj, ok := parseJSONObject(raw)
	if !ok {
		return nil, false
	}
	out := make(map[uuid.UUID]int64, len(obj))
	for k, v := range obj {
		u, ok := ParseUUIDString(k)
		if !ok {
			return nil, false
		}
		n, ok := parseNonNegInt64(v)
		if !ok {
			return nil, false
		}
		out[u] = n
	}
	return out, true
}

func parseNonNegInt64(raw json.RawMessage) (int64, bool) {
	b := bytes.TrimSpace(raw)
	if len(b) == 0 || b[0] < '0' || b[0] > '9' {
		return 0, false
	}
	if bytes.ContainsAny(b, ".eE") {
		return 0, false
	}
	n, err := strconv.ParseInt(string(b), 10, 64)
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}

func encodeCursor(epoch uuid.UUID, owners []Owner, cur map[uuid.UUID]int64, friends map[uuid.UUID]friendship) (string, error) {
	o := make(map[string]int64, len(owners))
	began := make(map[string]int64)
	for _, ow := range owners {
		if rev := cur[ow.UserID]; rev > 0 {
			o[ow.UserID.String()] = rev
			if b := friends[ow.UserID].began; b > 0 {
				began[ow.UserID.String()] = b
			}
		}
	}
	b, err := json.Marshal(cursorWire{
		V: 1,
		E: epoch.String(),
		O: o,
		S: began,
	})
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

type revWorkout struct {
	rev     int64
	deleted bool
	row     Workout
}

type revCustomExercise struct {
	rev int64
	row CustomExercise
}

type revRoutine struct {
	rev     int64
	deleted bool
	row     Routine
}

type revRoutineFolder struct {
	rev     int64
	deleted bool
	row     RoutineFolder
}

type revBodyWeight struct {
	rev     int64
	deleted bool
	row     BodyWeight
}

type revExerciseNote struct {
	rev int64
	row ExerciseNote
}

type revExerciseSetting struct {
	rev int64
	row ExerciseSetting
}

type revInboxMark struct {
	rev int64
	row InboxMark
}

type revReaction struct {
	rev int64
	row Reaction
}

type revProfile struct {
	rev int64
	row Profile
}

type ownerChunk struct {
	profile          *revProfile
	workouts         []revWorkout
	customExercises  []revCustomExercise
	routines         []revRoutine
	routineFolders   []revRoutineFolder
	bodyWeights      []revBodyWeight
	reactions        []revReaction
	exerciseNotes    []revExerciseNote
	exerciseSettings []revExerciseSetting
	inboxMarks       []revInboxMark
}

// pullQuerier is satisfied by both *pgxpool.Conn and pgx.Tx so pull helpers
// work inside Pull's pipelined connection transaction and Push's pgx.Tx.
type pullQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults
}

type pullSnapshot struct {
	epoch      uuid.UUID
	serverTime time.Time
	owners     []Owner
	friends    map[uuid.UUID]friendship
	tip        map[uuid.UUID]int64
}

// beginPullSnapshot starts the REPEATABLE READ read-only transaction, sets the
// statement timeout, and loads epoch, server time, self, friends, and tips in
// one pipelined batch. Closing br here ensures the connection is never busy if
// Pull rolls back.
func beginPullSnapshot(ctx context.Context, q pullQuerier, userID uuid.UUID) (pullSnapshot, error) {
	b := &pgx.Batch{}
	b.Queue("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
	b.Queue("SET LOCAL statement_timeout = '5000ms'")
	b.Queue(
		`SELECT sm.epoch, now(), COALESCE(p.display_name, u.username), COALESCE(ss.rev, 0)
		 FROM server_meta sm
		 JOIN users u ON u.id = $1
		 LEFT JOIN profiles p ON p.user_id = u.id
		 LEFT JOIN sync_state ss ON ss.user_id = u.id
		 WHERE sm.id = 1`, userID)
	b.Queue(
		`SELECT f.friend_id, f.created_at, f.since_rev, f.invited, COALESCE(p.display_name, u.username), COALESCE(ss.friend_rev, 0)
		 FROM friendships f
		 JOIN users u ON u.id = f.friend_id
		 LEFT JOIN profiles p ON p.user_id = f.friend_id
		 LEFT JOIN sync_state ss ON ss.user_id = f.friend_id
		 WHERE f.user_id = $1 AND f.friend_id <> $1
		 ORDER BY f.friend_id`, userID)

	br := q.SendBatch(ctx, b)
	defer func() { _ = br.Close() }()

	// 1. BEGIN, 2. SET LOCAL statement_timeout
	for range 2 {
		if _, err := br.Exec(); err != nil {
			return pullSnapshot{}, err
		}
	}

	// 3. Epoch, server time, self display name, and self rev.
	var snap pullSnapshot
	var selfName string
	var selfRev int64
	if err := br.QueryRow().Scan(&snap.epoch, &snap.serverTime, &selfName, &selfRev); err != nil {
		return pullSnapshot{}, err
	}

	snap.owners = make([]Owner, 0, 8)
	snap.friends = make(map[uuid.UUID]friendship)
	snap.tip = make(map[uuid.UUID]int64, 8)
	snap.owners = append(snap.owners, Owner{
		UserID:       userID,
		Self:         true,
		DisplayName:  selfName,
		FriendsSince: nil,
	})
	snap.tip[userID] = selfRev

	// 4. Friends, display names, and friend_rev tips.
	friendRows, err := br.Query()
	if err != nil {
		return pullSnapshot{}, err
	}
	for friendRows.Next() {
		var fid uuid.UUID
		var since time.Time
		var sinceRev *int64
		var invited bool
		var dname string
		var friendRev int64
		if err := friendRows.Scan(&fid, &since, &sinceRev, &invited, &dname, &friendRev); err != nil {
			friendRows.Close()
			return pullSnapshot{}, err
		}
		if sinceRev != nil {
			snap.friends[fid] = friendship{since: *sinceRev, began: since.UnixMilli()}
		}
		ts := Timestamp(since)
		snap.owners = append(snap.owners, Owner{
			UserID:       fid,
			Self:         false,
			DisplayName:  dname,
			FriendsSince: &ts,
			Invited:      &invited,
		})
		snap.tip[fid] = friendRev
	}
	if err := friendRows.Err(); err != nil {
		return pullSnapshot{}, err
	}
	if err := br.Close(); err != nil {
		return pullSnapshot{}, err
	}
	return snap, nil
}

// Pull fetches visible changes since rawCursor in one REPEATABLE READ read-only
// transaction. protocol is the client's version: it changes the shape of
// reactions and comments, never who may see what.
func (s *Service) Pull(ctx context.Context, userID uuid.UUID, protocol int, rawCursor string, limit int) (PullResponse, error) {
	social, notes := protocol >= ProtocolSocial, protocol >= ProtocolNotes
	settings, inbox := protocol >= ProtocolExerciseSettings, protocol >= ProtocolInbox
	if limit <= 0 {
		limit = DefaultPullLimit
	}
	if limit > MaxPullLimit {
		limit = MaxPullLimit
	}

	var curParsed *parsedCursor
	reset := false
	if rawCursor != "" {
		var ok bool
		curParsed, ok = decodeCursor(rawCursor)
		if !ok {
			reset = true
		}
	}

	resp := PullResponse{
		Owners:          []Owner{},
		Workouts:        []Workout{},
		CustomExercises: []CustomExercise{},
		Routines:        []Routine{},
		RoutineFolders:  []RoutineFolder{},
		BodyWeights:     []BodyWeight{},
		Reactions:       []Reaction{},
		Deleted:         []Tombstone{},
	}
	if social {
		// Set before the fast path returns: clients reject a page without it.
		resp.People = []Person{}
	}
	if notes {
		resp.ExerciseNotes = []ExerciseNote{}
	}
	if settings {
		resp.ExerciseSettings = []ExerciseSetting{}
	}
	if inbox {
		resp.InboxMarks = []InboxMark{}
	}

	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return PullResponse{}, err
	}
	defer conn.Release()

	committed := false
	defer func() {
		if committed {
			return
		}
		rawConn := conn.Conn()
		if rawConn.IsClosed() || rawConn.PgConn().IsBusy() || rawConn.PgConn().TxStatus() == 'I' {
			return
		}
		_, _ = conn.Exec(ctx, "ROLLBACK")
	}()

	commit := func() error {
		committed = true
		tag, err := conn.Exec(ctx, "COMMIT")
		if err != nil {
			return err
		}
		if tag.String() != "COMMIT" {
			return pgx.ErrTxCommitRollback
		}
		return nil
	}

	// Round trip 1: BEGIN, statement_timeout, epoch + serverTime + self, and friends + tips.
	snap, err := beginPullSnapshot(ctx, conn, userID)
	if err != nil {
		return PullResponse{}, err
	}

	epoch := snap.epoch
	owners := snap.owners
	if !inbox {
		for i := range owners {
			owners[i].Invited = nil
		}
	}
	friends := snap.friends
	tip := snap.tip
	resp.ServerTime = Timestamp(snap.serverTime)
	resp.Owners = owners

	// Build starting cursor per visible owner (dropping non-owners).
	cur := make(map[uuid.UUID]int64, len(owners))
	if !reset && curParsed != nil {
		if curParsed.epoch != epoch {
			reset = true
		} else {
			for _, ow := range owners {
				if r, ok := curParsed.owners[ow.UserID]; ok {
					if r > tip[ow.UserID] {
						reset = true
						break
					}
					if r > 0 && curParsed.began[ow.UserID] != friends[ow.UserID].began {
						// The entry is from an earlier friendship, so the
						// phone may hold rows whose tombstones it can't get.
						// Newer clients drop this friend's rows themselves
						// when friendsSince changes.
						if social {
							continue
						}
						reset = true
						break
					}
					cur[ow.UserID] = r
				}
			}
		}
	}
	if reset {
		for k := range cur {
			delete(cur, k)
		}
	}

	// Fast path: every owner already at tip and no reset.
	allAtTip := true
	for _, ow := range owners {
		if cur[ow.UserID] < tip[ow.UserID] {
			allAtTip = false
			break
		}
	}
	if allAtTip {
		enc, err := encodeCursor(epoch, owners, cur, friends)
		if err != nil {
			return PullResponse{}, err
		}
		if err := commit(); err != nil {
			return PullResponse{}, err
		}
		resp.Cursor = enc
		resp.HasMore = false
		resp.Reset = reset
		return resp, nil
	}

	// Walk owners in order: self first, then friends sorted by user ID.
	rowCount := 0
	authors := make(map[uuid.UUID]struct{})
	sentExercises := make(map[uuid.UUID]struct{})
	addExercise := func(ce CustomExercise) {
		if _, sent := sentExercises[ce.ID]; sent {
			return
		}
		sentExercises[ce.ID] = struct{}{}
		resp.CustomExercises = append(resp.CustomExercises, ce)
		rowCount++
	}
	for _, ow := range owners {
		isSelf := ow.Self
		for cur[ow.UserID] < tip[ow.UserID] && rowCount < limit {
			c := cur[ow.UserID]
			chunk, err := queryOwnerChunk(ctx, conn, ow.UserID, isSelf, social, notes, settings, inbox, friends[ow.UserID].since, c, 0)
			if err != nil {
				return PullResponse{}, err
			}

			cut, hi := findCutRev(chunk)
			var nextCur int64
			if !cut {
				nextCur = tip[ow.UserID]
			} else {
				kept := filterChunkBeforeRev(chunk, hi)
				if chunkTotalRows(kept) > 0 {
					chunk = kept
					nextCur = hi - 1
				} else {
					// One single rev holds more than N rows; fetch the whole rev with no limit.
					chunk, err = queryOwnerChunk(ctx, conn, ow.UserID, isSelf, social, notes, settings, inbox, friends[ow.UserID].since, 0, hi)
					if err != nil {
						return PullResponse{}, err
					}
					nextCur = hi
				}
			}

			// Append chunk into page response.
			if chunk.profile != nil {
				p := chunk.profile.row
				resp.Profile = &p
				rowCount++
			}

			var liveWorkouts []Workout
			for _, w := range chunk.workouts {
				if w.deleted {
					resp.Deleted = append(resp.Deleted, Tombstone{
						Entity:  EntityWorkout,
						ID:      w.row.ID,
						OwnerID: w.row.OwnerID,
					})
					rowCount++
				} else {
					liveWorkouts = append(liveWorkouts, w.row)
				}
			}
			if len(liveWorkouts) > 0 {
				extra, err := attachWorkoutChildren(ctx, conn, ow.UserID, liveWorkouts, isSelf, social)
				if err != nil {
					return PullResponse{}, err
				}
				for _, ce := range extra.exercises {
					addExercise(ce)
				}
				resp.Reactions = append(resp.Reactions, extra.legacyReactions...)
				rowCount += len(extra.legacyReactions)
				for _, lw := range liveWorkouts {
					rowCount++ // workout row
					rowCount += len(lw.Reactions) + len(lw.Comments)
					for _, r := range lw.Reactions {
						authors[r.OwnerID] = struct{}{}
					}
					for _, cm := range lw.Comments {
						authors[cm.OwnerID] = struct{}{}
					}
					for _, e := range lw.Entries {
						rowCount++ // entry row
						rowCount += len(e.Sets)
					}
				}
				resp.Workouts = append(resp.Workouts, liveWorkouts...)
			}

			edited := chunk.customExercises
			if !isSelf {
				if edited, err = keepShared(ctx, conn, edited); err != nil {
					return PullResponse{}, err
				}
			}
			for _, ce := range edited {
				addExercise(ce.row)
			}
			for _, rt := range chunk.routines {
				if rt.deleted {
					resp.Deleted = append(resp.Deleted, Tombstone{
						Entity:  EntityRoutine,
						ID:      rt.row.ID,
						OwnerID: rt.row.OwnerID,
					})
				} else {
					resp.Routines = append(resp.Routines, rt.row)
				}
				rowCount++
			}
			for _, rf := range chunk.routineFolders {
				if rf.deleted {
					resp.Deleted = append(resp.Deleted, Tombstone{
						Entity:  EntityRoutineFolder,
						ID:      rf.row.ID,
						OwnerID: rf.row.OwnerID,
					})
				} else {
					resp.RoutineFolders = append(resp.RoutineFolders, rf.row)
				}
				rowCount++
			}
			for _, bw := range chunk.bodyWeights {
				if bw.deleted {
					resp.Deleted = append(resp.Deleted, Tombstone{
						Entity:  EntityBodyWeight,
						ID:      bw.row.ID,
						OwnerID: bw.row.OwnerID,
					})
				} else {
					resp.BodyWeights = append(resp.BodyWeights, bw.row)
				}
				rowCount++
			}
			for _, r := range chunk.reactions {
				resp.Reactions = append(resp.Reactions, r.row)
				rowCount++
			}

			for _, n := range chunk.exerciseNotes {
				resp.ExerciseNotes = append(resp.ExerciseNotes, n.row)
				rowCount++
			}
			for _, n := range chunk.exerciseSettings {
				resp.ExerciseSettings = append(resp.ExerciseSettings, n.row)
				rowCount++
			}
			for _, n := range chunk.inboxMarks {
				resp.InboxMarks = append(resp.InboxMarks, n.row)
				rowCount++
			}

			cur[ow.UserID] = nextCur
		}
		if rowCount >= limit {
			break
		}
	}

	if social {
		resp.People, err = loadPeople(ctx, conn, authors)
		if err != nil {
			return PullResponse{}, err
		}
	}

	hasMore := false
	for _, ow := range owners {
		if cur[ow.UserID] < tip[ow.UserID] {
			hasMore = true
			break
		}
	}

	enc, err := encodeCursor(epoch, owners, cur, friends)
	if err != nil {
		return PullResponse{}, err
	}
	if err := commit(); err != nil {
		return PullResponse{}, err
	}
	resp.Cursor = enc
	resp.HasMore = hasMore
	resp.Reset = reset
	return resp, nil
}

// loadPeople returns the display names of reaction and comment authors.
func loadPeople(ctx context.Context, q pullQuerier, authors map[uuid.UUID]struct{}) ([]Person, error) {
	people := []Person{}
	if len(authors) == 0 {
		return people, nil
	}
	rows, err := q.Query(ctx,
		`SELECT u.id, COALESCE(p.display_name, u.username)
		 FROM users u LEFT JOIN profiles p ON p.user_id = u.id
		 WHERE u.id = ANY($1) ORDER BY u.id`, setToSlice(authors))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.UserID, &p.DisplayName); err != nil {
			return nil, err
		}
		people = append(people, p)
	}
	return people, rows.Err()
}

// keepShared drops custom exercises that friends may no longer see. It's a
// query of its own because edits are rare and planning it takes longer than
// the rest of a small pull.
func keepShared(ctx context.Context, q pullQuerier, edited []revCustomExercise) ([]revCustomExercise, error) {
	if len(edited) == 0 {
		return nil, nil
	}
	ids := make([]uuid.UUID, len(edited))
	for i, ce := range edited {
		ids[i] = ce.row.ID
	}
	rows, err := q.Query(ctx, `SELECT ce.id FROM custom_exercises ce WHERE ce.id = ANY($1) AND `+sharedExerciseSQL, ids)
	if err != nil {
		return nil, err
	}
	shared, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(edited, func(ce revCustomExercise) bool { return !slices.Contains(shared, ce.row.ID) }), nil
}

// queryOwnerChunk queries one owner's tables in a single pgx batch.
// When exactRev == 0 it reads rows above afterRev with N+1 limits.
// When exactRev > 0 it reads rows at exactRev with no limit (whole-rev fallback).
//
// The owner reads by rev. Friends read by friend_rev, which counts only what
// they can see. A workout they can't see comes back as deleted, and only if it
// went away after the friendship began (since).
func queryOwnerChunk(ctx context.Context, q pullQuerier, owner uuid.UUID, isSelf, social, notes, settings, inbox bool, since, afterRev, exactRev int64) (ownerChunk, error) {
	b := &pgx.Batch{}
	var chunk ownerChunk

	cmp, bound := ">", afterRev
	workoutLimit, entityLimit := new(int), new(int)
	*workoutLimit, *entityLimit = WorkoutChunkSize+1, EntityChunkSize+1
	if exactRev > 0 {
		cmp, bound = "=", exactRev
		workoutLimit, entityLimit = nil, nil // LIMIT NULL is no limit
	}

	if isSelf {
		b.Queue(
			`SELECT id, owner_id, rev, deleted, private, updated_at, title, notes, started_at, finished_at, routine_id, source
			 FROM workouts WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
			owner, bound, workoutLimit)
		b.Queue(
			`SELECT id, owner_id, rev, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides
			 FROM custom_exercises WHERE owner_id = $1 AND NOT deleted AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
			owner, bound, entityLimit)
		b.Queue(
			`SELECT user_id, display_name, weight_unit, private_by_default, rev, updated_at
			 FROM profiles WHERE user_id = $1 AND rev `+cmp+` $2`,
			owner, bound)
		b.Queue(
			`SELECT id, owner_id, rev, deleted, updated_at, name, folder_id, position, notes, exercises, weekdays, right_sides
			 FROM routines WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
			owner, bound, entityLimit)
		b.Queue(
			`SELECT id, owner_id, rev, deleted, updated_at, name, position
			 FROM routine_folders WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
			owner, bound, entityLimit)
		b.Queue(
			`SELECT id, owner_id, rev, deleted, updated_at, measured_at, weight_g
			 FROM body_weights WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
			owner, bound, entityLimit)
		if !social {
			// What the caller put on friends' sets. Newer clients get these
			// with the friend's workout.
			b.Queue(
				`SELECT r.id, r.owner_id, r.target_owner_id, r.workout_id, r.set_id, r.removed, r.rev, r.updated_at
				 FROM reactions r
				 WHERE r.owner_id = $1 AND r.rev `+cmp+` $2 AND (SELECT NOT w.private FROM workouts w WHERE w.id = r.workout_id)
				 ORDER BY r.rev, r.id LIMIT $3`,
				owner, bound, entityLimit)
		}
		if notes {
			b.Queue(
				`SELECT id, owner_id, rev, updated_at, exercise_id, text
				 FROM exercise_notes WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
				owner, bound, entityLimit)
		}
		if settings {
			b.Queue(
				`SELECT id, owner_id, rev, updated_at, exercise_id, done_as
				 FROM exercise_settings WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
				owner, bound, entityLimit)
		}
		if inbox {
			b.Queue(
				`SELECT id, owner_id, rev, updated_at, key, seen_at, cleared_at
				 FROM inbox_marks WHERE owner_id = $1 AND rev `+cmp+` $2 ORDER BY rev, id LIMIT $3`,
				owner, bound, entityLimit)
		}
	} else {
		b.Queue(
			`SELECT id, owner_id, friend_rev, private OR deleted, false, updated_at, title, notes, started_at, finished_at, routine_id, source
			 FROM workouts WHERE owner_id = $1 AND friend_rev `+cmp+` $2
			   AND (NOT (private OR deleted) OR friend_rev > $4)
			 ORDER BY friend_rev, id LIMIT $3`,
			owner, bound, workoutLimit, since)
		b.Queue(
			`SELECT ce.id, ce.owner_id, ce.friend_rev, ce.updated_at, ce.name, ce.kind, ce.equipment, ce.primary_muscles, ce.secondary_muscles, ce.archived, ce.sides
			 FROM custom_exercises ce
			 WHERE ce.owner_id = $1 AND NOT ce.deleted AND ce.friend_rev `+cmp+` $2
			 ORDER BY ce.friend_rev, ce.id LIMIT $3`,
			owner, bound, entityLimit)
	}

	br := q.SendBatch(ctx, b)
	defer func() { _ = br.Close() }()

	// 1. Workouts
	if err := scanChunkWorkouts(br, &chunk.workouts); err != nil {
		return ownerChunk{}, err
	}
	// 2. Custom exercises
	if err := scanChunkCustomExercises(br, &chunk.customExercises); err != nil {
		return ownerChunk{}, err
	}
	if isSelf {
		// 3. Profile
		var p Profile
		var rev int64
		var updatedAt time.Time
		err := br.QueryRow().Scan(&p.ID, &p.DisplayName, &p.WeightUnit, &p.PrivateByDefault, &rev, &updatedAt)
		if err == nil {
			p.UpdatedAt = Timestamp(updatedAt)
			chunk.profile = &revProfile{rev: rev, row: p}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return ownerChunk{}, err
		}
		// 4. Routines
		if err := scanChunkRoutines(br, &chunk.routines); err != nil {
			return ownerChunk{}, err
		}
		// 5. Routine folders
		if err := scanChunkRoutineFolders(br, &chunk.routineFolders); err != nil {
			return ownerChunk{}, err
		}
		// 6. Body weights
		if err := scanChunkBodyWeights(br, &chunk.bodyWeights); err != nil {
			return ownerChunk{}, err
		}
		// 7. Reactions, for clients that read them apart from workouts
		if !social {
			if err := scanChunkReactions(br, &chunk.reactions); err != nil {
				return ownerChunk{}, err
			}
		}
		// 8. Exercise notes
		if notes {
			if err := scanChunkExerciseNotes(br, &chunk.exerciseNotes); err != nil {
				return ownerChunk{}, err
			}
		}
		// 9. Exercise settings
		if settings {
			if err := scanChunkExerciseSettings(br, &chunk.exerciseSettings); err != nil {
				return ownerChunk{}, err
			}
		}
		// 10. Inbox marks
		if inbox {
			if err := scanChunkInboxMarks(br, &chunk.inboxMarks); err != nil {
				return ownerChunk{}, err
			}
		}
	}

	if err := br.Close(); err != nil {
		return ownerChunk{}, err
	}
	return chunk, nil
}

func scanChunkWorkouts(br pgx.BatchResults, dst *[]revWorkout) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rw revWorkout
		var updatedAt, startedAt time.Time
		var finishedAt *time.Time
		if err := rows.Scan(
			&rw.row.ID, &rw.row.OwnerID, &rw.rev, &rw.deleted, &rw.row.Private, &updatedAt,
			&rw.row.Title, &rw.row.Notes, &startedAt, &finishedAt, &rw.row.RoutineID, &rw.row.Source,
		); err != nil {
			rows.Close()
			return err
		}
		rw.row.UpdatedAt = Timestamp(updatedAt)
		rw.row.StartedAt = Timestamp(startedAt)
		rw.row.FinishedAt = tsPtr(finishedAt)
		rw.row.Entries = []ExerciseEntry{}
		*dst = append(*dst, rw)
	}
	return rows.Err()
}

func scanChunkCustomExercises(br pgx.BatchResults, dst *[]revCustomExercise) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rce revCustomExercise
		var updatedAt time.Time
		if err := rows.Scan(
			&rce.row.ID, &rce.row.OwnerID, &rce.rev, &updatedAt,
			&rce.row.Name, &rce.row.Kind, &rce.row.Equipment,
			&rce.row.PrimaryMuscles, &rce.row.SecondaryMuscles, &rce.row.Archived, &rce.row.Sides,
		); err != nil {
			rows.Close()
			return err
		}
		rce.row.UpdatedAt = Timestamp(updatedAt)
		if rce.row.PrimaryMuscles == nil {
			rce.row.PrimaryMuscles = []string{}
		}
		if rce.row.SecondaryMuscles == nil {
			rce.row.SecondaryMuscles = []string{}
		}
		*dst = append(*dst, rce)
	}
	return rows.Err()
}

func scanChunkRoutines(br pgx.BatchResults, dst *[]revRoutine) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rr revRoutine
		var updatedAt time.Time
		var exJSON, rightJSON []byte
		if err := rows.Scan(
			&rr.row.ID, &rr.row.OwnerID, &rr.rev, &rr.deleted, &updatedAt,
			&rr.row.Name, &rr.row.FolderID, &rr.row.Position, &rr.row.Notes, &exJSON, &rr.row.Weekdays, &rightJSON,
		); err != nil {
			rows.Close()
			return err
		}
		rr.row.UpdatedAt = Timestamp(updatedAt)
		if !rr.deleted {
			if err := json.Unmarshal(exJSON, &rr.row.Exercises); err != nil {
				rows.Close()
				return err
			}
			if rr.row.Exercises == nil {
				rr.row.Exercises = []RoutineExercise{}
			}
			if err := json.Unmarshal(rightJSON, &rr.row.RightSides); err != nil {
				rows.Close()
				return err
			}
		}
		*dst = append(*dst, rr)
	}
	return rows.Err()
}

func scanChunkRoutineFolders(br pgx.BatchResults, dst *[]revRoutineFolder) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rf revRoutineFolder
		var updatedAt time.Time
		if err := rows.Scan(
			&rf.row.ID, &rf.row.OwnerID, &rf.rev, &rf.deleted, &updatedAt,
			&rf.row.Name, &rf.row.Position,
		); err != nil {
			rows.Close()
			return err
		}
		rf.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, rf)
	}
	return rows.Err()
}

func scanChunkBodyWeights(br pgx.BatchResults, dst *[]revBodyWeight) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var bw revBodyWeight
		var updatedAt, measuredAt time.Time
		if err := rows.Scan(
			&bw.row.ID, &bw.row.OwnerID, &bw.rev, &bw.deleted, &updatedAt,
			&measuredAt, &bw.row.WeightG,
		); err != nil {
			rows.Close()
			return err
		}
		bw.row.UpdatedAt = Timestamp(updatedAt)
		bw.row.MeasuredAt = Timestamp(measuredAt)
		*dst = append(*dst, bw)
	}
	return rows.Err()
}

func scanChunkReactions(br pgx.BatchResults, dst *[]revReaction) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var rr revReaction
		var updatedAt time.Time
		if err := rows.Scan(
			&rr.row.ID, &rr.row.OwnerID, &rr.row.TargetOwnerID,
			&rr.row.WorkoutID, &rr.row.SetID, &rr.row.Removed,
			&rr.rev, &updatedAt,
		); err != nil {
			rows.Close()
			return err
		}
		rr.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, rr)
	}
	return rows.Err()
}

func scanChunkExerciseNotes(br pgx.BatchResults, dst *[]revExerciseNote) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var n revExerciseNote
		var updatedAt time.Time
		if err := rows.Scan(&n.row.ID, &n.row.OwnerID, &n.rev, &updatedAt, &n.row.ExerciseID, &n.row.Text); err != nil {
			rows.Close()
			return err
		}
		n.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, n)
	}
	return rows.Err()
}

func scanChunkExerciseSettings(br pgx.BatchResults, dst *[]revExerciseSetting) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var n revExerciseSetting
		var updatedAt time.Time
		if err := rows.Scan(&n.row.ID, &n.row.OwnerID, &n.rev, &updatedAt, &n.row.ExerciseID, &n.row.DoneAs); err != nil {
			rows.Close()
			return err
		}
		n.row.UpdatedAt = Timestamp(updatedAt)
		*dst = append(*dst, n)
	}
	return rows.Err()
}

func scanChunkInboxMarks(br pgx.BatchResults, dst *[]revInboxMark) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	for rows.Next() {
		var n revInboxMark
		var updatedAt time.Time
		var seenAt, clearedAt *time.Time
		if err := rows.Scan(&n.row.ID, &n.row.OwnerID, &n.rev, &updatedAt, &n.row.Key, &seenAt, &clearedAt); err != nil {
			rows.Close()
			return err
		}
		n.row.UpdatedAt = Timestamp(updatedAt)
		n.row.SeenAt, n.row.ClearedAt = tsPtr(seenAt), tsPtr(clearedAt)
		*dst = append(*dst, n)
	}
	return rows.Err()
}

// findCutRev checks whether any query in chunk hit its N+1 limit and returns
// the smallest last rev among all cut queries.
func findCutRev(c ownerChunk) (cut bool, hi int64) {
	check := func(rev int64) {
		if !cut || rev < hi {
			cut = true
			hi = rev
		}
	}
	if len(c.workouts) > WorkoutChunkSize {
		check(c.workouts[len(c.workouts)-1].rev)
	}
	if len(c.customExercises) > EntityChunkSize {
		check(c.customExercises[len(c.customExercises)-1].rev)
	}
	if len(c.routines) > EntityChunkSize {
		check(c.routines[len(c.routines)-1].rev)
	}
	if len(c.routineFolders) > EntityChunkSize {
		check(c.routineFolders[len(c.routineFolders)-1].rev)
	}
	if len(c.bodyWeights) > EntityChunkSize {
		check(c.bodyWeights[len(c.bodyWeights)-1].rev)
	}
	if len(c.reactions) > EntityChunkSize {
		check(c.reactions[len(c.reactions)-1].rev)
	}
	if len(c.exerciseNotes) > EntityChunkSize {
		check(c.exerciseNotes[len(c.exerciseNotes)-1].rev)
	}
	if len(c.exerciseSettings) > EntityChunkSize {
		check(c.exerciseSettings[len(c.exerciseSettings)-1].rev)
	}
	if len(c.inboxMarks) > EntityChunkSize {
		check(c.inboxMarks[len(c.inboxMarks)-1].rev)
	}
	return cut, hi
}

func filterChunkBeforeRev(c ownerChunk, hi int64) ownerChunk {
	var out ownerChunk
	if c.profile != nil && c.profile.rev < hi {
		out.profile = c.profile
	}
	for _, x := range c.workouts {
		if x.rev < hi {
			out.workouts = append(out.workouts, x)
		}
	}
	for _, x := range c.customExercises {
		if x.rev < hi {
			out.customExercises = append(out.customExercises, x)
		}
	}
	for _, x := range c.routines {
		if x.rev < hi {
			out.routines = append(out.routines, x)
		}
	}
	for _, x := range c.routineFolders {
		if x.rev < hi {
			out.routineFolders = append(out.routineFolders, x)
		}
	}
	for _, x := range c.bodyWeights {
		if x.rev < hi {
			out.bodyWeights = append(out.bodyWeights, x)
		}
	}
	for _, x := range c.reactions {
		if x.rev < hi {
			out.reactions = append(out.reactions, x)
		}
	}
	for _, x := range c.exerciseNotes {
		if x.rev < hi {
			out.exerciseNotes = append(out.exerciseNotes, x)
		}
	}
	for _, x := range c.exerciseSettings {
		if x.rev < hi {
			out.exerciseSettings = append(out.exerciseSettings, x)
		}
	}
	for _, x := range c.inboxMarks {
		if x.rev < hi {
			out.inboxMarks = append(out.inboxMarks, x)
		}
	}
	return out
}

func chunkTotalRows(c ownerChunk) int {
	n := len(c.workouts) + len(c.customExercises) + len(c.routines) + len(c.routineFolders) + len(c.bodyWeights) + len(c.reactions) + len(c.exerciseNotes) + len(c.exerciseSettings) + len(c.inboxMarks)
	if c.profile != nil {
		n++
	}
	return n
}

// workoutExtras are rows that go into the page next to the workouts.
type workoutExtras struct {
	exercises       []CustomExercise // owner's, used by the workouts; friends only
	legacyReactions []Reaction       // for owners on clients before ProtocolSocial
}

// attachWorkoutChildren loads what travels inside owner's workouts, in one pgx
// batch: live entries and sets, and for social clients reactions and comments.
// For friends (isSelf == false), only completed sets are loaded and entries with
// no completed sets are dropped. Callers must have checked that the reader may
// see every workout passed in.
func attachWorkoutChildren(ctx context.Context, q pullQuerier, owner uuid.UUID, workouts []Workout, isSelf, social bool) (workoutExtras, error) {
	var extra workoutExtras
	if len(workouts) == 0 {
		return extra, nil
	}
	ids := make([]uuid.UUID, len(workouts))
	byID := make(map[uuid.UUID]int, len(workouts))
	for i := range workouts {
		ids[i] = workouts[i].ID
		byID[workouts[i].ID] = i
		workouts[i].Entries = []ExerciseEntry{}
		if social {
			workouts[i].Reactions = []WorkoutReaction{}
			workouts[i].Comments = []Comment{}
		} else {
			workouts[i].Private = nil
		}
	}

	b := &pgx.Batch{}
	b.Queue(
		`SELECT id, workout_id, exercise_id, position, superset_group, rest_seconds, sides, notes
		 FROM exercise_entries
		 WHERE workout_id = ANY($1) AND NOT deleted
		 ORDER BY position, id`, ids)
	if isSelf {
		b.Queue(
			`SELECT id, workout_id, entry_id, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds,
			        side, other_weight_g, other_reps, other_completed_at
			 FROM sets
			 WHERE workout_id = ANY($1) AND NOT deleted
			 ORDER BY position, id`, ids)
	} else {
		b.Queue(
			// The other side is only planned until it's logged, and plans stay
			// with the owner.
			`SELECT id, workout_id, entry_id, position, type, weight_g, reps, duration_s, distance_m, rpe, completed_at, pr_kinds,
			        side,
			        CASE WHEN other_completed_at IS NOT NULL THEN other_weight_g END,
			        CASE WHEN other_completed_at IS NOT NULL THEN other_reps END,
			        other_completed_at
			 FROM sets
			 WHERE workout_id = ANY($1) AND NOT deleted AND completed_at IS NOT NULL
			 ORDER BY position, id`, ids)
	}

	if social {
		b.Queue(
			`SELECT workout_id, id, owner_id, set_id, emoji, updated_at FROM reactions
			 WHERE workout_id = ANY($1) AND NOT removed
			 UNION ALL
			 SELECT workout_id, id, owner_id, NULL, emoji, updated_at FROM workout_reactions
			 WHERE workout_id = ANY($1) AND NOT removed
			 ORDER BY updated_at, id`, ids)
		b.Queue(
			`SELECT workout_id, id, owner_id, text, created_at FROM comments
			 WHERE workout_id = ANY($1) AND NOT deleted
			 ORDER BY created_at, id`, ids)
	} else if isSelf {
		b.Queue(
			// Not from ex-friends: these clients drop rows of people who aren't
			// in owners, and would store them again right after.
			`SELECT id, owner_id, target_owner_id, workout_id, set_id, removed, rev, updated_at
			 FROM reactions WHERE workout_id = ANY($1)
			   AND owner_id IN (SELECT friend_id FROM friendships WHERE user_id = $2)
			 ORDER BY updated_at, id`, ids, owner)
	}

	br := q.SendBatch(ctx, b)
	defer func() { _ = br.Close() }()

	type entryRow struct {
		workoutID uuid.UUID
		entry     ExerciseEntry
	}
	entryRows, err := br.Query()
	if err != nil {
		return extra, err
	}
	var entries []entryRow
	for entryRows.Next() {
		var er entryRow
		if err := entryRows.Scan(
			&er.entry.ID, &er.workoutID, &er.entry.ExerciseID, &er.entry.Position,
			&er.entry.SupersetGroup, &er.entry.RestSeconds, &er.entry.Sides, &er.entry.Notes,
		); err != nil {
			entryRows.Close()
			return extra, err
		}
		er.entry.Sets = []Set{}
		entries = append(entries, er)
	}
	if err := entryRows.Err(); err != nil {
		return extra, err
	}

	setsByEntry := make(map[uuid.UUID][]Set, len(entries))
	doneSets := make(map[uuid.UUID]struct{})
	setRows, err := br.Query()
	if err != nil {
		return extra, err
	}
	for setRows.Next() {
		var s Set
		var wid, eid uuid.UUID
		var completedAt, otherCompletedAt *time.Time
		if err := setRows.Scan(
			&s.ID, &wid, &eid, &s.Position, &s.Type,
			&s.WeightG, &s.Reps, &s.DurationS, &s.DistanceM, &s.RPE,
			&completedAt, &s.PRKinds,
			&s.Side, &s.OtherWeightG, &s.OtherReps, &otherCompletedAt,
		); err != nil {
			setRows.Close()
			return extra, err
		}
		s.CompletedAt = tsPtr(completedAt)
		s.OtherCompletedAt = tsPtr(otherCompletedAt)
		if completedAt != nil {
			doneSets[s.ID] = struct{}{}
		}
		if s.PRKinds == nil {
			s.PRKinds = []string{}
		}
		setsByEntry[eid] = append(setsByEntry[eid], s)
	}
	if err := setRows.Err(); err != nil {
		return extra, err
	}
	if social {
		if err := scanNestedReactions(br, workouts, byID, doneSets); err != nil {
			return extra, err
		}
		if err := scanNestedComments(br, workouts, byID); err != nil {
			return extra, err
		}
	} else if isSelf {
		var rows []revReaction
		if err := scanChunkReactions(br, &rows); err != nil {
			return extra, err
		}
		for _, rx := range rows {
			extra.legacyReactions = append(extra.legacyReactions, rx.row)
		}
	}
	if err := br.Close(); err != nil {
		return extra, err
	}

	used := make(map[uuid.UUID]struct{}) // exercises of the entries kept
	for i := range entries {
		er := &entries[i]
		if ss := setsByEntry[er.entry.ID]; len(ss) > 0 {
			er.entry.Sets = ss
		}
		if !isSelf && len(er.entry.Sets) == 0 {
			continue
		}
		if idx, ok := byID[er.workoutID]; ok {
			workouts[idx].Entries = append(workouts[idx].Entries, er.entry)
			used[er.entry.ExerciseID] = struct{}{}
		}
	}
	if !isSelf && len(used) > 0 {
		// Only the owner's: an entry can name anyone's exercise.
		rows, err := loadCustomExercises(ctx, q, owner, setToSlice(used))
		if err != nil {
			return extra, err
		}
		extra.exercises = rows
	}
	return extra, nil
}

func loadCustomExercises(ctx context.Context, q pullQuerier, owner uuid.UUID, ids []uuid.UUID) ([]CustomExercise, error) {
	b := &pgx.Batch{}
	b.Queue(
		`SELECT id, owner_id, rev, updated_at, name, kind, equipment, primary_muscles, secondary_muscles, archived, sides
		 FROM custom_exercises WHERE id = ANY($1) AND owner_id = $2 AND NOT deleted ORDER BY id`, ids, owner)
	br := q.SendBatch(ctx, b)
	defer func() { _ = br.Close() }()
	var rows []revCustomExercise
	if err := scanChunkCustomExercises(br, &rows); err != nil {
		return nil, err
	}
	if err := br.Close(); err != nil {
		return nil, err
	}
	out := make([]CustomExercise, len(rows))
	for i, ce := range rows {
		out[i] = ce.row
	}
	return out, nil
}

// scanNestedReactions adds reactions to their workouts, except ones on a set
// that isn't done or isn't in this copy.
func scanNestedReactions(br pgx.BatchResults, workouts []Workout, byID map[uuid.UUID]int, doneSets map[uuid.UUID]struct{}) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var wid uuid.UUID
		var rx WorkoutReaction
		var updatedAt time.Time
		if err := rows.Scan(&wid, &rx.ID, &rx.OwnerID, &rx.SetID, &rx.Emoji, &updatedAt); err != nil {
			return err
		}
		if rx.SetID != nil {
			if _, done := doneSets[*rx.SetID]; !done {
				continue
			}
		}
		rx.UpdatedAt = Timestamp(updatedAt)
		if i, ok := byID[wid]; ok {
			workouts[i].Reactions = append(workouts[i].Reactions, rx)
		}
	}
	return rows.Err()
}

func scanNestedComments(br pgx.BatchResults, workouts []Workout, byID map[uuid.UUID]int) error {
	rows, err := br.Query()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var wid uuid.UUID
		var cm Comment
		var createdAt time.Time
		if err := rows.Scan(&wid, &cm.ID, &cm.OwnerID, &cm.Text, &createdAt); err != nil {
			return err
		}
		cm.CreatedAt = Timestamp(createdAt)
		if i, ok := byID[wid]; ok {
			workouts[i].Comments = append(workouts[i].Comments, cm)
		}
	}
	return rows.Err()
}
